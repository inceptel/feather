import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import compression from 'compression'
import { loadConfig } from './config.js'
import { createJsonState, isRecord } from './state.js'
import { listAgents } from './harnesses/index.js'
import { killTmux, sendTerminalKeys, tmuxCaptureText, tmuxIsActive } from './tmux.js'
import { installTyping } from './core/typing.js'
import { createOriginGuard } from './security.js'
import { attachTerminalWebSocket } from './ws-terminal.js'
import { installWorkspaceRoutes } from './routes-workspace.js'
import { createLlmClient } from './core/llm.js'
import { createStreamHub } from './core/stream.js'
import { createLinksService } from './core/links.js'
import { createAutopilot } from './core/autopilot.js'
import { createSidecarService } from './core/sidecar.js'
import { createInboxService } from './core/inbox.js'
import { createInboxActions, renderInboxPwaHtml } from './core/inbox-actions.js'
import { createAutoSwipeService } from './core/inbox-autoswipe.js'
import { createInboxVoiceService } from './core/inbox-voice.js'
import { createInboxVoiceProviders } from './core/inbox-voice-providers.js'
import { createInboxCopilotService } from './core/inbox-copilot.js'
import { createWikiService } from './core/wiki.js'
import { createMemoryService } from './core/memory.js'
import { createSearchIndex } from './core/search.js'
import { createScheduler } from './core/scheduler.js'
import { createUsageService } from './core/usage.js'
import { createChatService } from './core/chats.js'
import { ensureCliLinks } from './core/cli-install.js'
import { installFileRoutes } from './core/files.js'
import { startVoiceProcess } from './core/voice-process.js'
import { createPersonalServices } from './core/personal.js'

export function createFeatherServer(env = process.env) {
  const config = loadConfig(env)
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 })
  if (!config.readOnly) {
    try { ensureCliLinks({ appDir: config.appDir, binDir: path.join(config.home, '.local', 'bin') }) }
    catch (err) { console.warn(`[cli-install] could not link ~/.local/bin CLIs: ${err.message}`) }
  }

  const chatsState = createJsonState({ file: config.files.chats, defaultValue: {}, validate: isRecord, rootDir: config.stateDir })
  const receiptsState = createJsonState({ file: config.files.receipts, defaultValue: {}, validate: isRecord, rootDir: config.stateDir })
  const pinsState = createJsonState({ file: config.files.pins, defaultValue: {}, validate: isRecord, rootDir: config.stateDir })
  const quickLinksState = createJsonState({ file: config.files.quickLinks, defaultValue: [], validate: Array.isArray, rootDir: config.stateDir })
  for (const st of [chatsState, receiptsState, pinsState, quickLinksState]) st.assertValid()

  const buildVersion = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(config.appDir, 'version.json'), 'utf8')).version || '3.0.0' }
    catch { return '3.0.0' }
  })()

  const llm = createLlmClient({ gateways: config.llmGateways, home: config.home, env })
  const searchIndex = createSearchIndex({ dbPath: config.files.searchDb })
  const wiki = createWikiService({ wikiDir: config.wikiDir })

  let chats, autopilot, inbox, links, scheduler, memory, sidecar
  let searchDirty = true
  let searchSyncPromise = null
  let searchDebounce = null

  function runSearchSync() {
    if (searchSyncPromise) return searchSyncPromise
    searchDirty = false
    searchSyncPromise = searchIndex.sync(chats.collectCandidates())
      .catch(e => console.warn('[search]', e.message))
      .finally(() => { searchSyncPromise = null })
    return searchSyncPromise
  }

  function scheduleSearchSync(delayMs = 2000) {
    searchDirty = true
    if (searchDebounce) return
    searchDebounce = setTimeout(() => { searchDebounce = null; void runSearchSync() }, delayMs)
    searchDebounce.unref?.()
  }

  const streamHub = createStreamHub({
    resolveAdapter: (id) => chats.resolveAdapter(id),
    resolvePath: (id) => chats.resolveTranscriptPath(id),
    onMessage: (sessionId, msg, finalText) => {
      searchDirty = true
      if (msg.turnEnd) {
        scheduleSearchSync(2000)
        scheduler?.onSessionTurnEnd(sessionId, finalText)
        autopilot.onTurnEnd(sessionId, finalText)
        const entry = chatsState.read()[sessionId]
        const skipInbox = entry?.isSidecarPeer || entry?.autopilot?.enabled || entry?.standby
        if (!skipInbox) {
          const isForeground = streamHub.hasSessionClients(sessionId)
          void inbox.recordTurnEnd(sessionId, finalText, { isForeground }).catch(err => console.warn(`[inbox] turnEnd failed: ${err.message}`))
        }
      }
    },
  })

  links = createLinksService({
    chatsState,
    home: config.home,
    onFrontChanged: (chatId, payload) => streamHub.broadcastSession(chatId, 'front_updated', payload),
    resolveDriverForPeer: (peerId) => sidecar?.driverForPeer(peerId) || null,
  })

  const { prefs, brief, intake } = createPersonalServices({ config, llm, streamHub, getInbox: () => inbox, getChats: () => chats })

  chats = createChatService({
    config, chatsState, receiptsState, streamHub, searchIndex, linksService: links,
    listSidecarGroups: () => sidecar?.listGroups() || [],
    readUserPrefs: () => prefs.readForPrompt(),
    readMemorySummary: () => memory?.readSummary() || '',
  })

  memory = createMemoryService({
    file: config.files.memory,
    wikiDir: config.wikiDir,
    llm,
    listRecentSessions: () => chats.listSessions({ limit: 20 }).filter(s => !chatsState.read()[s.id]?.isSidecarPeer),
    getMessages: (id, limit, before) => chats.getMessages(id, limit, before),
    onConsolidated: () => {
      // Background housekeeping: auto-commit wiki changes silently without spamming Inbox.
      void wiki.commitIfDirty().catch(() => {})
    },
  })

  autopilot = createAutopilot({
    chatsState,
    maxIterations: config.autopilotMaxIterations,
    sendToChat: (id, text, opts) => chats.sendToChat(id, text, opts),
    onStateChange: (id, ap) => {
      streamHub.broadcastSession(id, 'autopilot', ap)
      streamHub.broadcastGlobal('sessions_changed', { id })
    },
  })

  let autoSwipe
  inbox = createInboxService({
    file: config.files.inbox,
    llm,
    chatsState,
    sendToChat: (id, text) => chats.sendToChat(id, text),
    createChat: (opts) => chats.createChat(opts),
    onUpdate: (ev) => streamHub.broadcastGlobal('inbox_updated', ev),
    onIncomingCard: (card) => autoSwipe ? autoSwipe.applyOnIncoming(card) : card,
  })
  autoSwipe = createAutoSwipeService({
    file: path.join(config.stateDir, 'inbox-autoswipe.json'),
    brief,
    inbox,
  })
  const inboxActions = createInboxActions({
    inbox, chats, chatsState, llm, ompSessionsDir: config.harness.ompSessionsDir,
  })
  const inboxVoiceProviders = createInboxVoiceProviders({ home: config.home, env })
  const inboxVoice = createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm, providers: inboxVoiceProviders })
  const inboxCopilot = createInboxCopilotService({
    inbox,
    stateDir: config.stateDir,
    scriptPath: path.join(config.appDir, 'bin/feather-inbox-copilot.mjs'),
    port: config.port,
  })

  sidecar = createSidecarService({
    dir: config.sidecarsDir,
    defaultAgent: config.defaultAgent,
    spawnPeer: (opts) => chats.createChat(opts),
    sendToChat: (id, text) => chats.sendToChat(id, text),
    killPeer: (id) => chats.deleteChat(id),
    isDriverAlive: (id) => tmuxIsActive(id),
  })

  scheduler = createScheduler({
    file: config.files.scheduler,
    runsFile: config.files.schedulerRuns,
    logsDir: path.join(config.stateDir, 'scheduler-logs'),
    runChatRule: async (rule, _run, { maySend } = {}) => {
      if (rule.sessionId) {
        const res = await chats.sendToChat(rule.sessionId, rule.prompt, { maySend })
        return { sessionId: rule.sessionId, cancelled: Boolean(res?.cancelled) }
      }
      if (maySend && !maySend()) return { sessionId: null, cancelled: true }
      const created = await chats.createChat({ agent: rule.agent, model: rule.model, cwd: rule.cwd, name: `Scheduled: ${rule.id}`, prompt: rule.prompt, automated: true })
      return { sessionId: created.id }
    },
    onKillSession: (id) => killTmux(id),
    onWrapUpNudge: (run) => {
      if (run.sessionId) void chats.sendToChat(run.sessionId, 'Wrapping up soon (75% of timeout reached) — please record verified progress and finish cleanly.').catch(() => {})
    },
    isSessionIdle: (id) => !tmuxIsActive(id),
    onRunFinished: (record) => {
      // Only surface failures/timeouts in Inbox; successful chat runs already post via recordTurnEnd,
      // and command jobs (e.g. mail-digest) post their own structured cards when warranted.
      if (record.outcome !== 'done' && record.outcome !== 'stopped') {
        void inbox.addDigest({
          title: `Schedule failed: ${record.ruleId} (${record.outcome})`,
          summary: record.detail || `Finished with status: ${record.outcome}`,
          sessionId: record.sessionId || null,
          kind: 'needs_you',
          source: 'alert',
          dedupeKey: `schedule-fail:${record.ruleId}`,
        }).catch(() => {})
      }
    },
  })

  const usage = createUsageService({ config, chatsState, env })

  // ── Express routes ────────────────────────────────────────────────────────
  const originGuard = createOriginGuard({ publicOrigin: config.publicOrigin, publicHost: config.publicHost })
  const app = express()
  app.use('/api', originGuard.middleware)
  if (config.readOnly) {
    app.use('/api', (req, res, next) => {
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
      return res.status(403).json({ error: 'Feather is running in read-only canary mode' })
    })
  }
  app.use(compression({
    filter(req, res) {
      if (req.headers.accept === 'text/event-stream') return false
      if (String(res.getHeader('Content-Type') || '').includes('text/event-stream')) return false
      return compression.filter(req, res)
    },
  }))
  const typing = installTyping(app, {
    model: String(env.FEATHER_TYPING_MODEL || '').trim(), stateDir: config.stateDir, readOnly: config.readOnly,
  })
  app.use(express.json({ limit: '512kb' }))
  app.use('/uploads', express.static(config.uploadsDir))

  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req, res)) }
    catch (err) {
      const code = Number.isInteger(err?.status) && err.status >= 100 && err.status < 600 ? err.status : 500
      res.status(code).json({ error: err?.message || 'Internal server error' })
    }
  }

  // Health & discovery
  app.get('/api/health', (_req, res) => res.json({
    status: 'ok',
    version: buildVersion,
    uptime: process.uptime(),
    capabilities: { typing: typing.enabled, readOnly: config.readOnly, voice: config.voiceEnabled, standbyPool: config.standbyPoolCapacity > 0 },
    gateways: llm.listGateways(),
  }))
  app.get('/api/agents', wrap(() => listAgents().then(agents => ({ agents, defaultAgent: config.defaultAgent }))))
  app.get('/api/events', (req, res) => streamHub.handleGlobalSse(req, res))

  // Sessions & Chats (Voice-compatible + clean v3 surface)
  app.get('/api/sessions', wrap(async req => {
    const query = String(req.query.q || '')
    if (query && searchDirty) await runSearchSync()
    return {
      sessions: chats.listSessions({
        limit: parseInt(req.query.limit || '100', 10),
        query,
        idFilter: req.query.id ? String(req.query.id) : null,
        includeArchived: req.query.includeArchived === '1',
      }),
    }
  }))
  const safeCreateBody = (body) => {
    const { id: _ignored, ...rest } = (body && typeof body === 'object' ? body : {})
    return rest
  }
  app.post('/api/chats', wrap(req => chats.createChat(safeCreateBody(req.body))))
  app.post('/api/sessions', wrap(req => chats.createChat(safeCreateBody(req.body))))
  app.get('/api/chats/:id/status', wrap(req => {
    const entry = chatsState.read()[req.params.id]
    if (!entry) throw Object.assign(new Error('chat not found'), { status: 404 })
    return { id: req.params.id, ...entry, status: 'ready' }
  }))
  app.get('/api/sessions/:id/messages', wrap(req => chats.getMessages(req.params.id, parseInt(req.query.limit || '100', 10), parseInt(req.query.before || '0', 10))))
  app.get('/api/sessions/:id/stream', (req, res) => streamHub.handleSessionSse(req, res))
  app.post('/api/sessions/:id/send', wrap(async req => {
    const res = await chats.sendToChat(req.params.id, req.body?.text, { messageId: req.get('X-Feather-Message-ID') || null })
    inbox.clearForSession(req.params.id)
    return res
  }))
  app.post('/api/sessions/:id/resume', wrap(req => { chats.resumeChatProcess(req.params.id, req.body?.cwd); return { ok: true } }))
  app.post('/api/sessions/:id/interrupt', wrap(req => { autopilot.stop(req.params.id); chats.interruptChat(req.params.id); return { ok: true } }))
  app.post('/api/sessions/:id/keys', wrap(req => { sendTerminalKeys(req.params.id, req.body?.keys || []); return { ok: true } }))
  app.get('/api/sessions/:id/screen', wrap(req => {
    if (!tmuxIsActive(req.params.id)) throw Object.assign(new Error('session not active'), { status: 404 })
    return { text: tmuxCaptureText(req.params.id, req.query.lines ?? 2000) }
  }))
  app.post('/api/sessions/:id/rename', wrap(req => chats.rename(req.params.id, req.body?.title)))
  app.post('/api/sessions/:id/delete', wrap(req => chats.deleteChat(req.params.id)))
  app.post('/api/sessions/:id/unarchive', wrap(req => chats.unarchiveChat(req.params.id)))
  app.get('/api/sessions/:id/diff', wrap(req => chats.gitDiff(req.params.id)))
  app.get('/api/sessions/:id/export', (req, res) => {
    try {
      const md = chats.exportMarkdown(req.params.id)
      res.setHeader('Content-Type', 'text/markdown')
      res.setHeader('Content-Disposition', `attachment; filename="chat-${req.params.id.slice(0, 8)}.md"`)
      res.send(md)
    } catch (err) { res.status(500).json({ error: err.message }) }
  })

  // Live harness event bridge (OMP live streaming / todos / context %)
  app.post('/api/internal/sessions/:id/events', (req, res) => {
    if (!chats.validateBridgeToken(req.params.id, req.get('X-Feather-Bridge-Token'))) return res.status(403).json({ error: 'invalid token' })
    streamHub.broadcastSession(req.params.id, 'agent_event', req.body || {})
    res.json({ ok: true })
  })

  // Autopilot (single-generation Keep Working / Stop)
  app.post('/api/sessions/:id/autopilot', wrap(req => {
    const { enabled, objective } = req.body || {}
    return enabled ? autopilot.start(req.params.id, { objective }) : autopilot.stop(req.params.id)
  }))

  // Chat Links & Front Page
  app.get('/api/chats/:id/links', wrap(req => ({ links: links.list(req.params.id) })))
  app.post('/api/chats/:id/links/add', wrap(req => ({ links: links.upsert(req.params.id, req.body || {}) })))
  app.post('/api/chats/:id/links/remove', wrap(req => ({ links: links.remove(req.params.id, req.body?.target) })))
  app.post('/api/chats/:id/links/order', wrap(req => ({ links: links.reorder(req.params.id, req.body?.targets) })))
  app.post('/api/internal/sessions/:id/links', wrap(req => {
    if (!chats.validateBridgeToken(req.params.id, req.get('X-Feather-Bridge-Token'))) throw Object.assign(new Error('invalid token'), { status: 403 })
    return links.agentAction(req.params.id, req.body || {})
  }))

  installWorkspaceRoutes(app, {
    wrap, config, inbox, inboxActions, autoSwipe, inboxVoice, inboxVoiceProviders, inboxCopilot, sidecar, wiki, memory, scheduler, autopilot, chats, chatsState, usage, quickLinksState, pinsState, prefs, brief, intake,
  })

  installFileRoutes(app, { config })

  // API 404 guard (never fall through to SPA HTML for unknown /api/* paths)
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }))

  // Static built frontend: immutable assets (404 if missing!), no-store HTML, dot-dir safe root
  if (fs.existsSync(config.staticDir)) {
    app.use('/assets', express.static(path.join(config.staticDir, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }))
    app.use('/assets', (_err, _req, res, _next) => res.status(404).type('text/plain').send('Asset not found'))
    app.use(express.static(config.staticDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
      },
    }))
    app.get('/inbox', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
      res.type('html').send(renderInboxPwaHtml(config.staticDir))
    })
    app.get('{*spa}', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
      res.sendFile('index.html', { root: config.staticDir })
    })
  }

  // ── HTTP + WebSocket Terminal ─────────────────────────────────────────────
  const server = http.createServer(app)
  server.requestTimeout = 0
  const wss = attachTerminalWebSocket(server, { config, originGuard })

  // Background intervals with per-tick error boundaries + boot recovery
  const timers = []
  function readLastAssistantText(id) {
    const { messages } = chats.getMessages(id, 10, 0)
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      // Stop at a real user turn: never replay a stale DONE/BLOCKED from an earlier turn!
      const isUserPrompt = m.role === 'user' && !(m.content || []).every(b => b.type === 'tool_result')
      if (isUserPrompt) return ''
      if (m.role === 'assistant') {
        const text = (m.content || []).filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n').trim()
        if (text) return text
      }
    }
    return ''
  }

  let voiceProc = null
  function startBackgroundLoops() {
    try { chats.recoverActiveWatchers() } catch (e) { console.warn('[boot] watcher recovery failed:', e.message) }
    try { autopilot.recoverOnBoot(readLastAssistantText) } catch (e) { console.warn('[boot] autopilot recovery failed:', e.message) }
    try { chats.initStandbyPool() } catch (e) { console.warn('[boot] standby pool failed:', e.message) }
    if (config.voiceEnabled && !config.readOnly) {
      try {
        voiceProc = startVoiceProcess({
          appDir: config.appDir,
          pidFile: path.join(config.stateDir, 'voice.pid'),
          port: config.voicePort,
          featherUrl: `http://127.0.0.1:${config.port}`,
          env,
        })
      } catch (e) { console.warn('[boot] voice process failed:', e.message) }
    }
    const tSearchBoot = setTimeout(() => void runSearchSync(), 2000)
    tSearchBoot.unref?.(); timers.push(tSearchBoot)
    const tSearchPeriodic = setInterval(() => { if (searchDirty) void runSearchSync() }, 2 * 60_000)
    tSearchPeriodic.unref?.(); timers.push(tSearchPeriodic)
    const tSched = setInterval(() => {
      try { scheduler.tick(run => tmuxIsActive(run.sessionId) ? 'running' : 'done') }
      catch (e) { console.warn('[scheduler] tick failed:', e.message) }
    }, 30_000)
    tSched.unref?.(); timers.push(tSched)
    const tReap = setInterval(() => {
      try { chats.reapIdle() } catch (e) { console.warn('[reap] failed:', e.message) }
      try { chats.pruneReceipts() } catch (e) { console.warn('[receipts] prune failed:', e.message) }
      try { inbox.pruneStale() } catch (e) { console.warn('[inbox] prune failed:', e.message) }
      void wiki.commitIfDirty().catch(e => console.warn('[wiki] commit failed:', e.message))
    }, 5 * 60_000)
    tReap.unref?.(); timers.push(tReap)
    const tMem = setInterval(() => {
      void memory.consolidate().catch(e => console.warn('[memory] consolidate failed:', e.message))
    }, 30 * 60_000)
    tMem.unref?.(); timers.push(tMem)
  }

  function close() {
    typing.close()
    if (searchDebounce) clearTimeout(searchDebounce)
    for (const t of timers) { clearTimeout(t); clearInterval(t) }
    try { voiceProc?.stop() } catch {}
    chats.closeStandbyPool()
    chats.flushFactsCache()
    autopilot.closeAll()
    links.closeAll()
    streamHub.closeAll()
    searchIndex.close()
    try { wss.close() } catch {}
    server.close()
  }

  return { app, server, config, startBackgroundLoops, close, services: { chats, inbox, links, autopilot, sidecar, wiki, memory, scheduler, llm, searchIndex, prefs, brief, intake } }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { server, config, startBackgroundLoops, close } = createFeatherServer()
  server.listen(config.port, config.host, () => {
    console.log(`Feather v3 listening on http://${config.host}:${config.port}`)
    startBackgroundLoops()
  })
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { close(); process.exit(0) })
}
