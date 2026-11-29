import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { activeTmuxSessions, killTmux } from '../tmux.js'
import { allAdapters, detectAgentForSession, getAdapter } from '../harnesses/index.js'
import { lastMessageMsFromFile } from './stream.js'

const ACTIVE_MS = 10 * 60 * 1000
const LEGACY_WORKER_TITLE_RE = /^(?:caretaker|marketer|replyguy)\s*[·:–-]|^wiki caretaker:/i

export function createChatDiscovery({ config, chatsState, searchIndex, linksService, getMessages, resolveAdapter, resolveTranscriptPath }) {
  const factsCache = new Map() // fpath -> { size, mtimeMs, title, cwd, isWorker, activityMs }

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

    // Map archived external IDs as well so Codex/AGY tombstones never reappear under externalId
    const archivedExternal = new Set()
    for (const entry of Object.values(meta)) {
      if (entry?.archived && entry.externalId) archivedExternal.add(entry.externalId)
    }

    const results = []
    const seen = new Set()

    for (const c of candidates) {
      if (idFilter && c.id !== idFilter) continue
      const entry = meta[c.id]
      seen.add(c.id)
      if ((entry?.archived || archivedExternal.has(c.id)) && !idFilter) continue
      if (qLc) {
        const titleHit = (entry?.title || '').toLowerCase().includes(qLc) || c.id.toLowerCase().includes(qLc)
        if (!matches.has(c.id) && !titleHit) continue
      }
      const facts = inspectCandidate(c)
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
      if (entry?.archived && !idFilter) continue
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
      const adapter = getAdapter(entry.agent)
      const fpath = adapter?.transcriptPath(id, entry, config)
      const activity = Math.max(fpath ? lastMessageMsFromFile(fpath, adapter, 0) : 0, active.get(id.slice(0, 8)) || 0)
      if (now - activity > config.idleMs) { killTmux(id); reaped++ }
    }
    return reaped
  }

  return { collectCandidates, listSessions, exportMarkdown, gitDiff, reapIdle }
}
