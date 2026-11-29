import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createKeyedLock } from '../sendlock.js'
import { isRecord } from '../state.js'
import { httpError } from '../config.js'
import { activeTmuxSessions, deliverToTmux, interruptTmux, killTmux, shellQuote, tmuxIsActive, tmuxName, waitForPaneSettled } from '../tmux.js'
import { detectAgentForSession, getAdapter, isSupportedAgent } from '../harnesses/index.js'
import { releaseClaimedRollout } from '../harnesses/codex.js'
import { buildSystemPrompt } from '../prompts.js'
import { readLatestMessages } from './stream.js'
import { createChatDiscovery } from './chat-discovery.js'
import { createChatPool } from './chat-pool.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RECEIPT_TTL_MS = 14 * 24 * 60 * 60 * 1000
const MAX_RECEIPTS_PER_CHAT = 200

export function chatFolderSlug(name) {
  return String(name || 'new-chat').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'new-chat'
}

export function allocateChatFolder(root, name) {
  fs.mkdirSync(root, { recursive: true })
  const slug = chatFolderSlug(name)
  for (let n = 1; n < 10_000; n++) {
    const cwd = path.join(root, n === 1 ? slug : `${slug}-${n}`)
    try { fs.mkdirSync(cwd); return cwd }
    catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  throw httpError(500, 'could not allocate a unique chat folder')
}

export function createChatService({
  config,
  chatsState,
  receiptsState,
  streamHub,
  searchIndex,
  linksService,
  listSidecarGroups = () => [],
  readMemorySummary = () => '',
  tmuxIsActiveImpl = tmuxIsActive,
  deliverToTmuxImpl = deliverToTmux,
  waitForPaneSettledImpl = waitForPaneSettled,
}) {
  const sendLock = createKeyedLock()
  const bridgeTokens = new Map()
  const tokensDir = path.join(config.stateDir, 'tokens')
  const promptsDir = path.join(config.stateDir, 'prompts')
  const discoveryTimers = new Map()
  const readyPromises = new Map()

  fs.mkdirSync(tokensDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(promptsDir, { recursive: true, mode: 0o700 })

  const tokenFile = (id) => path.join(tokensDir, createHash('sha256').update(String(id)).digest('hex'))

  function issueBridgeEnv(id) {
    const token = randomUUID()
    bridgeTokens.set(id, token)
    fs.writeFileSync(tokenFile(id), token, { mode: 0o600 })
    const base = `http://127.0.0.1:${config.port}`
    return [
      `FEATHER_URL=${shellQuote(base)}`,
      `FEATHER_BRIDGE_URL=${shellQuote(`${base}/api/internal/sessions/${id}/events`)}`,
      `FEATHER_BRIDGE_TOKEN=${shellQuote(token)}`,
      `FEATHER_SESSION_ID=${shellQuote(id)}`,
    ].join(' ')
  }

  function revokeBridgeToken(id) {
    bridgeTokens.delete(id)
    try { fs.unlinkSync(tokenFile(id)) } catch {}
  }

  function validateBridgeToken(id, provided) {
    if (typeof provided !== 'string' || !provided) return false
    let expected = bridgeTokens.get(id)
    if (!expected) {
      try { expected = fs.readFileSync(tokenFile(id), 'utf8').trim(); if (expected) bridgeTokens.set(id, expected) }
      catch { return false }
    }
    if (!expected) return false
    const a = createHash('sha256').update(provided).digest()
    const b = createHash('sha256').update(expected).digest()
    return timingSafeEqual(a, b)
  }

  function resolveAdapter(sessionId) {
    const agent = detectAgentForSession(sessionId, chatsState.read(), config)
    return getAdapter(agent)
  }

  function resolveTranscriptPath(sessionId) {
    const meta = chatsState.read()
    const adapter = resolveAdapter(sessionId)
    return adapter?.transcriptPath(sessionId, meta[sessionId], config) || null
  }

  function writePromptFile(id, entry, sidecar = null) {
    if (!UUID_RE.test(String(id || ''))) throw httpError(400, 'invalid session id')
    const text = buildSystemPrompt({
      id,
      cwd: entry.cwd || config.home,
      title: entry.title || 'New chat',
      port: config.port,
      wikiDir: config.wikiDir,
      memorySummary: sidecar ? '' : readMemorySummary(),
      autopilot: entry.autopilot,
      sidecar,
      automated: Boolean(entry.automated),
    })
    const file = path.join(promptsDir, `${id}.md`)
    fs.writeFileSync(file, text, { mode: 0o600 })
    return { text, file }
  }

  function watchWhenReady(id, { fromEnd = false, maxAttempts = 30 } = {}) {
    const prev = discoveryTimers.get(id)
    if (prev) { clearTimeout(prev); discoveryTimers.delete(id) }
    const fpath = resolveTranscriptPath(id)
    if (fpath) {
      streamHub.watchTranscript(fpath, id, { fromEnd })
      return true
    }
    let attempts = 0
    const poll = () => {
      discoveryTimers.delete(id)
      attempts++
      const found = resolveTranscriptPath(id)
      if (found) {
        streamHub.watchTranscript(found, id, { fromEnd: false })
        streamHub.processFile(found, id)
        return
      }
      if (attempts < maxAttempts && tmuxIsActiveImpl(id)) {
        const t = setTimeout(poll, 2000)
        t.unref?.()
        discoveryTimers.set(id, t)
      }
    }
    const t = setTimeout(poll, 1500)
    t.unref?.()
    discoveryTimers.set(id, t)
    return false
  }

  function onAdopted(id, externalId, fpath) {
    chatsState.update(meta => meta[id] ? ({ ...meta, [id]: { ...meta[id], externalId } }) : meta)
    streamHub.resetOffset(id, 0)
    streamHub.watchTranscript(fpath, id, { fromEnd: false })
    streamHub.processFile(fpath, id)
  }

  function spawnChatProcess(id, { sidecar = null } = {}) {
    const entry = chatsState.read()[id]
    if (!entry) throw httpError(404, 'chat not found')
    const adapter = getAdapter(entry.agent || config.defaultAgent)
    if (!adapter) throw httpError(400, `unsupported agent: ${entry.agent}`)
    const bridgeEnv = issueBridgeEnv(id)
    const { text: systemPrompt, file: promptFile } = writePromptFile(id, entry, sidecar)
    const shouldContinue = () => {
      const cur = chatsState.read()[id]
      return Boolean(cur && !cur.archived && !cur.externalId)
    }
    adapter.spawn({ id, entry, cwd: entry.cwd, model: entry.model || '', promptFile, systemPrompt, bridgeEnv, config, onAdopted, shouldContinue })
    watchWhenReady(id, { fromEnd: false })
    const gate = Promise.resolve(
      adapter.waitUntilReady
        ? adapter.waitUntilReady({ id, entry, config })
        : waitForPaneSettledImpl(tmuxName(id)),
    ).then(ok => ok !== false).catch(() => false)
    readyPromises.set(id, gate)
    gate.then(ok => { if (ok && readyPromises.get(id) === gate) readyPromises.delete(id) })
    return gate
  }

  function resumeChatProcess(id, cwdOverride = null) {
    if (tmuxIsActiveImpl(id)) {
      watchWhenReady(id, { fromEnd: true })
      return { ok: true, alreadyActive: true }
    }
    const meta = chatsState.read()
    const agent = detectAgentForSession(id, meta, config)
    const adapter = getAdapter(agent)
    if (!adapter) throw httpError(400, `unsupported agent: ${agent}`)
    const entry = meta[id] || { agent, cwd: cwdOverride || config.home, title: id.slice(0, 8) }
    const fpath = adapter.transcriptPath(id, entry, config)
    if (fpath) streamHub.watchTranscript(fpath, id, { fromEnd: true })
    const bridgeEnv = issueBridgeEnv(id)
    const { text: systemPrompt, file: promptFile } = writePromptFile(id, entry)
    adapter.resume({ id, entry, cwd: cwdOverride || entry.cwd, model: entry.model || '', promptFile, systemPrompt, bridgeEnv, config, onAdopted })
    watchWhenReady(id, { fromEnd: true })
    return { ok: true, alreadyActive: false }
  }

  // Standby warm chat pool: pre-warms default-agent chats (especially agy after FEATHER_READY).
  let standbyPool = null
  function initStandbyPool() {
    if (standbyPool || !config.standbyPoolCapacity || config.readOnly) return
    const existingStandby = Object.entries(chatsState.read())
      .filter(([, e]) => e?.standby && !e.archived && e.agent === config.defaultAgent)
      .map(([id, e]) => ({ id, cwd: e.cwd, agent: e.agent }))
    standbyPool = createChatPool({
      capacity: config.standbyPoolCapacity,
      initialEntries: existingStandby,
      create: async () => {
        const id = randomUUID()
        const folder = allocateChatFolder(config.projectsDir, 'new-chat')
        fs.mkdirSync(folder, { recursive: true })
        const now = new Date().toISOString()
        const entry = {
          agent: config.defaultAgent,
          model: '',
          title: 'New chat',
          cwd: folder,
          ownedByV3: true,
          standby: true,
          createdAt: now,
          updatedAt: now,
        }
        chatsState.update(meta => ({ ...meta, [id]: entry }))
        const ok = await spawnChatProcess(id)
        if (!ok || !tmuxIsActiveImpl(id)) throw new Error(`standby ${config.defaultAgent} did not become ready`)
        return { id, cwd: folder, agent: config.defaultAgent }
      },
      healthy: (e) => tmuxIsActiveImpl(e.id) && Boolean(chatsState.read()[e.id]?.standby),
      claim: (e) => e,
      retire: (e) => {
        try { deleteChat(e.id) } catch {}
      },
      onError: (err) => console.warn(`[chat-pool] ${err.message}`),
    })
    void standbyPool.refill()
  }

  async function createChat({ id: requestedId = null, agent, model = '', name = '', title: rawTitle = '', cwd = '', prompt = '', requestId = null, sidecar = null, automated = false, openingPrompt = null } = {}) {
    const chosenAgent = agent || config.defaultAgent
    if (!isSupportedAgent(chosenAgent)) throw httpError(400, `unsupported agent: ${chosenAgent}`)
    if (requestedId != null && !UUID_RE.test(String(requestedId))) throw httpError(400, 'invalid chat id (UUID required)')

    if (requestId) {
      const existing = Object.entries(chatsState.read()).find(([, e]) => e.requestId === requestId)
      if (existing) return { id: existing[0], ...existing[1], status: 'ready' }
    }

    const title = String(name || rawTitle || '').trim().slice(0, 120) || 'New chat'
    const canClaimStandby = standbyPool && !requestedId && !cwd && !model && !sidecar && !automated && chosenAgent === config.defaultAgent
    const warm = canClaimStandby ? standbyPool.acquire() : null
    if (warm) {
      const now = new Date().toISOString()
      chatsState.update(meta => ({
        ...meta,
        [warm.id]: {
          ...meta[warm.id],
          standby: false,
          title,
          createdAt: now,
          updatedAt: now,
          ...(requestId ? { requestId } : {}),
        },
      }))
      const firstPrompt = openingPrompt || prompt
      if (firstPrompt && firstPrompt.trim()) {
        void sendToChat(warm.id, firstPrompt.trim()).catch(err => console.warn(`[chats] opening prompt failed for ${warm.id.slice(0, 8)}: ${err.message}`))
      }
      streamHub.broadcastGlobal('sessions_changed', { id: warm.id })
      return { id: warm.id, cwd: warm.cwd, agent: warm.agent, title, status: 'ready', fromPool: true }
    }

    const id = requestedId || randomUUID()
    const folder = cwd ? path.resolve(cwd) : allocateChatFolder(config.projectsDir, title)
    fs.mkdirSync(folder, { recursive: true })
    const now = new Date().toISOString()
    const entry = {
      agent: chosenAgent,
      model: String(model || '').trim(),
      title,
      cwd: folder,
      ownedByV3: true,
      ...(sidecar ? { isSidecarPeer: true } : {}),
      ...(automated ? { automated: true } : {}),
      createdAt: now,
      updatedAt: now,
      ...(requestId ? { requestId } : {}),
    }
    chatsState.update(meta => ({ ...meta, [id]: entry }))
    spawnChatProcess(id, { sidecar })

    const firstPrompt = openingPrompt || prompt
    if (firstPrompt && firstPrompt.trim()) {
      void sendToChat(id, firstPrompt.trim()).catch(err => console.warn(`[chats] opening prompt failed for ${id.slice(0, 8)}: ${err.message}`))
    }

    streamHub.broadcastGlobal('sessions_changed', { id })
    return { id, cwd: folder, agent: chosenAgent, title, status: 'ready' }
  }

  async function sendToChat(id, text, { messageId = null, maySend = null, resume = true } = {}) {
    const clean = String(text ?? '')
    if (!clean.trim()) throw httpError(400, 'message text is required')
    return sendLock(id, async () => {
      const hash = createHash('sha256').update(clean).digest('hex')
      if (messageId) {
        const prev = receiptsState.read()[id]?.[messageId]
        if (prev) {
          if (prev.hash !== hash) throw httpError(409, 'message id already used with different text')
          return prev.response
        }
      }
      if (maySend && !maySend()) return { ok: false, cancelled: true }
      if (!tmuxIsActiveImpl(id)) {
        if (!resume) return { ok: false, cancelled: true, dormant: true }
        readyPromises.delete(id)
        resumeChatProcess(id)
        await waitForPaneSettledImpl(tmuxName(id))
      } else if (readyPromises.has(id)) {
        const readyOk = await readyPromises.get(id)
        if (!readyOk || !tmuxIsActiveImpl(id)) {
          throw httpError(503, 'Chat agent did not finish starting — please retry')
        }
        if (maySend && !maySend()) return { ok: false, cancelled: true }
      }
      watchWhenReady(id, { fromEnd: true })
      const res = await deliverToTmuxImpl(id, clean, { maySend })
      if (res.cancelled) return { ok: false, cancelled: true }
      const response = { ok: true, submitted: true, sentAt: new Date().toISOString(), observed: res.observed }
      if (messageId) {
        receiptsState.update(all => {
          const perChat = isRecord(all[id]) ? { ...all[id] } : {}
          perChat[messageId] = { hash, response, at: Date.now() }
          return { ...all, [id]: perChat }
        })
      }
      chatsState.update(meta => meta[id] ? ({ ...meta, [id]: { ...meta[id], updatedAt: response.sentAt } }) : meta)
      return response
    })
  }

  function pruneReceipts() {
    const cutoff = Date.now() - RECEIPT_TTL_MS
    let pruned = 0
    receiptsState.update(all => {
      const next = {}
      for (const [sid, map] of Object.entries(all || {})) {
        if (!isRecord(map)) continue
        const kept = Object.entries(map)
          .filter(([, rec]) => (rec?.at || Date.parse(rec?.response?.sentAt || '') || 0) >= cutoff)
          .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
          .slice(0, MAX_RECEIPTS_PER_CHAT)
        pruned += Object.keys(map).length - kept.length
        if (kept.length) next[sid] = Object.fromEntries(kept)
      }
      return next
    })
    return pruned
  }

  function recoverActiveWatchers() {
    const active = activeTmuxSessions()
    if (!active.size) return 0
    const meta = chatsState.read()
    let attached = 0
    for (const [id, entry] of Object.entries(meta)) {
      if (entry?.archived || entry?.standby) continue
      if (!active.has(id.slice(0, 8))) continue
      if (watchWhenReady(id, { fromEnd: true })) attached++
    }
    return attached
  }

  function getMessages(sessionId, limit = 100, before = 0) {
    const adapter = resolveAdapter(sessionId)
    const fpath = resolveTranscriptPath(sessionId)
    if (!adapter || !fpath) return { messages: [], hasMore: false, cursor: 0, nextBefore: 0, working: false, activeToolIntent: null }
    return readLatestMessages(fpath, adapter, limit, before)
  }

  function rename(sessionId, title) {
    const clean = String(title || '').trim().slice(0, 120)
    if (!clean) throw httpError(400, 'title is required')
    chatsState.update(meta => ({ ...meta, [sessionId]: { ...(meta[sessionId] || {}), title: clean } }))
    streamHub.broadcastGlobal('sessions_changed', { id: sessionId, title: clean })
    return { ok: true, title: clean }
  }

  function deleteChat(sessionId) {
    const t = discoveryTimers.get(sessionId)
    if (t) { clearTimeout(t); discoveryTimers.delete(sessionId) }
    readyPromises.delete(sessionId)
    const entry = chatsState.read()[sessionId]
    revokeBridgeToken(sessionId)
    if (entry?.externalId) releaseClaimedRollout(entry.externalId)
    if (entry?.ownedByV3 || !config.reapOwnedOnly) killTmux(sessionId)
    chatsState.update(all => ({
      ...all,
      [sessionId]: { ...(all[sessionId] || {}), archived: true, standby: false, archivedAt: new Date().toISOString() },
    }))
    receiptsState.update(all => { if (!(sessionId in all)) return all; const n = { ...all }; delete n[sessionId]; return n })
    streamHub.forgetSession(sessionId)
    streamHub.broadcastGlobal('sessions_changed', { id: sessionId, archived: true })
    return { ok: true, archived: true }
  }

  function unarchiveChat(sessionId) {
    chatsState.update(all => {
      if (!all[sessionId]) return all
      const next = { ...all[sessionId] }
      delete next.archived
      delete next.archivedAt
      return { ...all, [sessionId]: next }
    })
    streamHub.broadcastGlobal('sessions_changed', { id: sessionId, archived: false })
    return { ok: true, archived: false }
  }

  const discovery = createChatDiscovery({
    config, chatsState, searchIndex, linksService, getMessages, resolveAdapter, resolveTranscriptPath, listSidecarGroups,
  })

  return {
    resolveAdapter, resolveTranscriptPath, validateBridgeToken,
    createChat, spawnChatProcess, resumeChatProcess, sendToChat,
    interruptChat: (id) => interruptTmux(id),
    getMessages, rename, deleteChat, unarchiveChat, pruneReceipts, recoverActiveWatchers,
    initStandbyPool,
    closeStandbyPool: () => standbyPool?.close(),
    standbyPoolSnapshot: () => standbyPool?.snapshot() || null,
    _setReadyPromiseForTest: (id, p) => readyPromises.set(id, p),
    ...discovery,
  }
}
