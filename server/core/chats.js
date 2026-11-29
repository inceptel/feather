import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createKeyedLock } from '../sendlock.js'
import { createJsonState, isRecord } from '../state.js'
import { httpError } from '../config.js'
import { activeTmuxSessions, deliverToTmux, interruptTmux, killTmux, shellQuote, tmuxIsActive, waitForPaneSettled } from '../tmux.js'
import { allAdapters, detectAgentForSession, getAdapter, isSupportedAgent } from '../harnesses/index.js'
import { buildSystemPrompt } from '../prompts.js'
import { lastMessageMsFromFile, readLatestMessages } from './stream.js'

const ACTIVE_MS = 10 * 60 * 1000
const LEGACY_WORKER_TITLE_RE = /^(?:caretaker|marketer|replyguy)\s*[·:–-]|^wiki caretaker:/i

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

export function createChatService({ config, chatsState, receiptsState, streamHub, searchIndex, linksService }) {
  const sendLock = createKeyedLock()
  const bridgeTokens = new Map() // sessionId -> token
  const tokensDir = path.join(config.stateDir, 'tokens')
  const promptsDir = path.join(config.stateDir, 'prompts')
  const factsCache = new Map()   // fpath -> { size, mtimeMs, title, cwd, isWorker, activityMs }

  fs.mkdirSync(tokensDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(promptsDir, { recursive: true, mode: 0o700 })

  function tokenFile(id) {
    return path.join(tokensDir, createHash('sha256').update(String(id)).digest('hex'))
  }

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
    const text = buildSystemPrompt({
      id,
      cwd: entry.cwd || config.home,
      title: entry.title || 'New chat',
      port: config.port,
      wikiDir: config.wikiDir,
      autopilot: entry.autopilot,
      sidecar,
    })
    const file = path.join(promptsDir, `${id}.md`)
    fs.writeFileSync(file, text, { mode: 0o600 })
    return { text, file }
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
    adapter.spawn({ id, entry, cwd: entry.cwd, model: entry.model || '', promptFile, systemPrompt, bridgeEnv, config, onAdopted })
    const existingPath = adapter.transcriptPath(id, entry, config)
    if (existingPath) streamHub.watchTranscript(existingPath, id, { fromEnd: false })
  }

  function resumeChatProcess(id, cwdOverride = null) {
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
  }

  async function createChat({ id: requestedId = null, agent, model = '', name = '', title: rawTitle = '', cwd = '', prompt = '', requestId = null, sidecar = null, openingPrompt = null } = {}) {
    const chosenAgent = agent || config.defaultAgent
    if (!isSupportedAgent(chosenAgent)) throw httpError(400, `unsupported agent: ${chosenAgent}`)

    if (requestId) {
      const existing = Object.entries(chatsState.read()).find(([, e]) => e.requestId === requestId)
      if (existing) return { id: existing[0], ...existing[1], status: 'ready' }
    }

    const id = requestedId || randomUUID()
    const title = String(name || rawTitle || '').trim().slice(0, 120) || 'New chat'
    const folder = cwd ? path.resolve(cwd) : allocateChatFolder(config.projectsDir, title)
    fs.mkdirSync(folder, { recursive: true })
    const now = new Date().toISOString()
    const entry = {
      agent: chosenAgent,
      model: String(model || '').trim(),
      title,
      cwd: folder,
      ownedByV3: true,
      createdAt: now,
      updatedAt: now,
      ...(requestId ? { requestId } : {}),
    }
    chatsState.update(meta => ({ ...meta, [id]: entry }))
    spawnChatProcess(id, { sidecar })

    const firstPrompt = openingPrompt || prompt
    if (firstPrompt && firstPrompt.trim()) {
      void (async () => {
        await waitForPaneSettled(`feather-${id.slice(0, 8)}`)
        await sendToChat(id, firstPrompt.trim())
      })().catch(err => console.warn(`[chats] opening prompt failed for ${id.slice(0, 8)}: ${err.message}`))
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
      if (!tmuxIsActive(id)) {
        if (!resume) return { ok: false, cancelled: true, dormant: true }
        resumeChatProcess(id)
        await waitForPaneSettled(`feather-${id.slice(0, 8)}`)
      }
      const res = await deliverToTmux(id, clean, { maySend })
      if (res.cancelled) return { ok: false, cancelled: true }
      const response = { ok: true, sentAt: new Date().toISOString(), observed: res.observed }
      if (messageId) {
        receiptsState.update(all => ({
          ...all,
          [id]: { ...(isRecord(all[id]) ? all[id] : {}), [messageId]: { hash, response } },
        }))
      }
      chatsState.update(meta => meta[id] ? ({ ...meta, [id]: { ...meta[id], updatedAt: response.sentAt } }) : meta)
      return response
    })
  }

  function inspectCandidate(c) {
    const cached = factsCache.get(c.fpath)
    if (cached && cached.size === c.size && cached.mtimeMs === c.mtimeMs) return cached
    const adapter = getAdapter(c.agent)
    const cap = adapter?.headBytes || 16 * 1024
    let buf = Buffer.alloc(0)
    try {
      const fd = fs.openSync(c.fpath, 'r')
      buf = Buffer.alloc(Math.min(cap, c.size))
      fs.readSync(fd, buf, 0, buf.length, 0)
      fs.closeSync(fd)
    } catch {}
    const extracted = adapter?.extractMeta(buf) || { cwd: '', title: null, isWorker: false }
    const activityMs = lastMessageMsFromFile(c.fpath, adapter, c.mtimeMs)
    const facts = { size: c.size, mtimeMs: c.mtimeMs, ...extracted, activityMs }
    factsCache.set(c.fpath, facts)
    return facts
  }

  function collectCandidates() {
    const meta = chatsState.read()
    const byId = new Map()
    for (const adapter of allAdapters()) {
      for (const c of adapter.discoverOnDisk(meta, config)) {
        const prev = byId.get(c.id)
        if (!prev || c.mtimeMs > prev.mtimeMs) byId.set(c.id, c)
      }
    }
    return [...byId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs)
  }

  function listSessions({ limit = 100, query = '', idFilter = null } = {}) {
    const meta = chatsState.read()
    const active = activeTmuxSessions()
    const now = Date.now()
    const candidates = collectCandidates()
    const matches = query ? searchIndex.search(query) : new Map()
    const qLc = query.toLowerCase().trim()

    const results = []
    const seen = new Set()

    for (const c of candidates) {
      if (idFilter && c.id !== idFilter) continue
      const entry = meta[c.id]
      if (qLc) {
        const titleHit = (entry?.title || '').toLowerCase().includes(qLc) || c.id.toLowerCase().includes(qLc)
        if (!matches.has(c.id) && !titleHit) continue
      }
      const facts = inspectCandidate(c)
      seen.add(c.id)
      const isLegacyWorker = !entry?.ownedByV3 && (facts.isWorker || LEGACY_WORKER_TITLE_RE.test(entry?.title || ''))
      if (isLegacyWorker && !idFilter) continue
      const createdMs = active.get(c.id.slice(0, 8)) || 0
      const activityMs = Math.max(facts.activityMs, createdMs)
      const hasTmux = active.has(c.id.slice(0, 8))
      const isActive = hasTmux && (now - activityMs) < ACTIVE_MS
      const mergedEntry = entry || { cwd: facts.cwd }
      results.push({
        id: c.id,
        agent: c.agent,
        title: entry?.title || facts.title || c.id.slice(0, 8),
        cwd: entry?.cwd || facts.cwd || '',
        updatedAt: new Date(Math.max(c.mtimeMs, Date.parse(entry?.updatedAt || '') || 0)).toISOString(),
        isActive,
        hasTmux,
        hasFrontPage: linksService.hasFrontPage(mergedEntry),
        autopilot: entry?.autopilot || null,
        match: matches.get(c.id) || null,
      })
      if (!qLc && !idFilter && results.length >= limit) break
    }

    // Include newly-spawned v3 chats that haven't written a JSONL line yet
    for (const [id, entry] of Object.entries(meta)) {
      if (seen.has(id)) continue
      if (!entry?.ownedByV3 && !idFilter) continue
      if (idFilter && id !== idFilter) continue
      if (qLc && !(entry.title || '').toLowerCase().includes(qLc) && !id.toLowerCase().includes(qLc)) continue
      const isActive = active.has(id.slice(0, 8))
      results.unshift({
        id,
        agent: entry.agent || config.defaultAgent,
        title: entry.title || 'New chat',
        cwd: entry.cwd || '',
        updatedAt: entry.updatedAt || entry.createdAt || new Date().toISOString(),
        isActive,
        hasTmux: isActive,
        hasFrontPage: linksService.hasFrontPage(entry),
        autopilot: entry.autopilot || null,
        match: null,
      })
    }

    results.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    return limit > 0 ? results.slice(0, limit) : results
  }

  function getMessages(sessionId, limit = 100, before = 0) {
    const adapter = resolveAdapter(sessionId)
    const fpath = resolveTranscriptPath(sessionId)
    if (!adapter || !fpath) return { messages: [], hasMore: false, cursor: 0, nextBefore: 0 }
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
    const meta = chatsState.read()
    const entry = meta[sessionId]
    const adapter = resolveAdapter(sessionId)
    revokeBridgeToken(sessionId)
    if (entry?.ownedByV3 || !config.reapOwnedOnly) {
      killTmux(sessionId)
      adapter?.cleanup(sessionId, entry, config)
    }
    chatsState.update(all => { const n = { ...all }; delete n[sessionId]; return n })
    receiptsState.update(all => { if (!(sessionId in all)) return all; const n = { ...all }; delete n[sessionId]; return n })
    streamHub.forgetSession(sessionId)
    streamHub.broadcastGlobal('sessions_changed', { id: sessionId, deleted: true })
    return { ok: true }
  }

  function exportMarkdown(sessionId) {
    const meta = chatsState.read()
    const agent = detectAgentForSession(sessionId, meta, config)
    const label = getAdapter(agent)?.label || agent
    const { messages } = getMessages(sessionId, 10_000, 0)
    const lines = [`# ${meta[sessionId]?.title || sessionId.slice(0, 8)} (${label})\n`]
    for (const msg of messages) {
      lines.push(`## ${msg.role === 'user' ? 'You' : label} — ${msg.timestamp || ''}\n`)
      for (const b of msg.content || []) {
        if (b.type === 'text' && b.text) lines.push(b.text)
        else if (b.type === 'tool_use') {
          const target = b.input?.file_path || b.input?.path || b.input?.Path || b.input?.command || b.input?.CommandLine || ''
          lines.push(`> **${b.name}** ${String(target).split('\n')[0].slice(0, 120)}\n`)
        }
      }
      lines.push('')
    }
    return lines.join('\n')
  }

  function gitDiff(sessionId) {
    const meta = chatsState.read()
    let cwd = meta[sessionId]?.cwd
    if (!cwd) {
      const fpath = resolveTranscriptPath(sessionId)
      if (fpath) {
        const adapter = resolveAdapter(sessionId)
        try { cwd = adapter?.extractMeta(fs.readFileSync(fpath).subarray(0, 32 * 1024))?.cwd } catch {}
      }
    }
    if (!cwd || !fs.existsSync(cwd)) return { isGit: false, files: [], diff: '' }
    try {
      const root = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      const status = execFileSync('git', ['-C', root, 'status', '--short'], { encoding: 'utf8' })
      const diff = execFileSync('git', ['-C', root, 'diff', '--no-color'], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 })
      const files = status.split('\n').filter(Boolean).map(l => ({ status: l.slice(0, 2).trim(), path: l.slice(3).trim() }))
      return { isGit: true, root, files, diff: diff.slice(0, 120_000) }
    } catch {
      return { isGit: false, files: [], diff: '' }
    }
  }

  function reapIdle() {
    const active = activeTmuxSessions()
    if (!active.size) return 0
    const meta = chatsState.read()
    const now = Date.now()
    let reaped = 0
    for (const [id, entry] of Object.entries(meta)) {
      if (config.reapOwnedOnly && !entry.ownedByV3) continue
      if (entry.autopilot?.enabled) continue
      if (!active.has(id.slice(0, 8))) continue
      const fpath = getAdapter(entry.agent)?.transcriptPath(id, entry, config)
      const activity = Math.max(fpath ? lastMessageMsFromFile(fpath, getAdapter(entry.agent), 0) : 0, active.get(id.slice(0, 8)) || 0)
      if (now - activity > config.idleMs) { killTmux(id); reaped++ }
    }
    return reaped
  }

  return {
    resolveAdapter, resolveTranscriptPath, validateBridgeToken,
    createChat, spawnChatProcess, resumeChatProcess, sendToChat,
    interruptChat: (id) => interruptTmux(id),
    listSessions, collectCandidates, getMessages, rename, deleteChat,
    exportMarkdown, gitDiff, reapIdle,
  }
}
