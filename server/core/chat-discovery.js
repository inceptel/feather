import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { inspectIdle, sameTranscript } from './idle.js'
import { activeTmuxSessions, killIfStillIdle } from '../tmux.js'
import { allAdapters, bookmarkId, detectAgentForSession, getAdapter } from '../harnesses/index.js'
import { lastMessageMsFromFile } from './stream.js'
import { createSessionFactsCache } from './session-facts-cache.js'
import { createModelLookup } from '../harnesses/models.js'

const run = promisify(execFile)
const ACTIVE_MS = 10 * 60 * 1000
const LEGACY_WORKER_TITLE_RE = /^(?:caretaker|marketer|replyguy)\s*[·:–-]|^wiki caretaker:/i

function attachSubcallsToParents(results, subcalls, homeDir) {
  if (!subcalls.length) return
  const norm = (p) => String(p || '').replace(/\/+$/, '')
  const rootHome = norm(homeDir)
  // Pick the most recently updated primary chat for each workspace cwd.
  const parentByCwd = new Map()
  const sortedPrimary = results
    .filter(r => !r.isSidecarPeer && !r.automated && !r.archived && r.cwd)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  for (const r of sortedPrimary) {
    const key = norm(r.cwd)
    if (!key || key === '/' || key === rootHome || key === '/tmp') continue
    if (!parentByCwd.has(key)) parentByCwd.set(key, r)
  }
  const findParent = (cwd) => {
    let cur = norm(cwd)
    while (cur && cur !== '/' && cur !== rootHome && cur !== '/tmp') {
      const hit = parentByCwd.get(cur)
      if (hit) return hit
      const parent = cur.slice(0, cur.lastIndexOf('/'))
      if (!parent || parent === cur) break
      cur = parent
    }
    return null
  }
  const peersByParent = new Map()
  for (const sc of subcalls) {
    const parent = findParent(sc.cwd)
    if (!parent) continue
    results.push({ ...sc.session, isSidecarPeer: true })
    const list = peersByParent.get(parent.id) || []
    list.push({
      sessionId: sc.session.id,
      role: sc.role || sc.session.agent,
      agent: sc.session.agent,
      title: sc.session.title,
      updatedAt: sc.session.updatedAt,
      ephemeral: true,
    })
    peersByParent.set(parent.id, list)
  }
  for (const [parentId, list] of peersByParent.entries()) {
    const parent = results.find(r => r.id === parentId)
    if (!parent) continue
    list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    const counts = new Map()
    const peers = list.map(p => {
      const n = (counts.get(p.role) || 0) + 1
      counts.set(p.role, n)
      return {
        sessionId: p.sessionId,
        role: n > 1 ? `${p.role} #${n}` : p.role,
        agent: p.agent,
        title: p.title,
        updatedAt: p.updatedAt,
        ephemeral: true,
      }
    })
    parent.sidecars = [...(parent.sidecars || []), { id: `subcalls:${parentId}`, peers }]
  }
}

export function createChatDiscovery({
  config,
  chatsState,
  searchIndex,
  linksService,
  getMessages,
  listSidecarGroups = () => [],
  isSending = () => false,
}) {
  const factsCache = createSessionFactsCache({ file: config.files?.factsCache })
  let latestFiles
  const sessionModels = createModelLookup({ config, targets(ids) {
    // Reuse the directory scan. The model endpoint must not walk hundreds
    // of session trees or infer a filename from a browser-supplied ID.
    if (!latestFiles) collectCandidates()
    const meta = chatsState.read()
    return ids.flatMap(id => {
      const file = latestFiles.get(id)
      const entry = meta[id]
      const agent = file?.agent || entry?.agent
      return agent && !entry?.standby ? [{ id,agent,entry,fpath:file?.fpath }] : []
    })
  }})

  function inspectCandidate(c) {
    const cached = factsCache.get(c.fpath, c.size, c.mtimeMs)
    if (cached) return cached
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
    const livePaths = new Set()
    for (const adapter of allAdapters()) {
      for (const c of adapter.discoverOnDisk(meta, config)) {
        livePaths.add(c.fpath)
        const prev = byId.get(c.id)
        if (!prev || c.mtimeMs > prev.mtimeMs) byId.set(c.id, c)
      }
    }
    factsCache.prune(livePaths)
    latestFiles = byId
    return [...byId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs)
  }

  function sidecarsByDriver() {
    const map = new Map()
    for (const g of listSidecarGroups()) {
      if (g.status !== 'active') continue
      const driver = (g.members || []).find(m => !m.spawned)
      if (!driver) continue
      const peers = (g.members || []).filter(m => m.spawned).map(m => ({ sessionId: m.sessionId, role: m.role, agent: m.agent }))
      const arr = map.get(driver.sessionId) || []
      arr.push({ id: g.id, peers })
      map.set(driver.sessionId, arr)
    }
    return map
  }

  function listSessions({ limit = 100, query = '', idFilter = null, includeArchived = false } = {}) {
    const meta = chatsState.read()
    idFilter = bookmarkId(idFilter, meta)
    const active = activeTmuxSessions()
    const now = Date.now()
    const candidates = collectCandidates()
    const matches = query ? searchIndex.search(query) : new Map()
    const qLc = query.toLowerCase().trim()
    const nestedSidecars = sidecarsByDriver()

    const archivedExternal = new Set()
    for (const entry of Object.values(meta)) {
      if (entry?.archived && entry.externalId) archivedExternal.add(entry.externalId)
    }

    const results = []
    const subcalls = []
    const seen = new Set()

    for (const c of candidates) {
      if (idFilter && c.id !== idFilter) continue
      const entry = meta[c.id]
      seen.add(c.id)
      if (entry?.standby && !idFilter) continue
      const isArchived = Boolean(entry?.archived || archivedExternal.has(c.id))
      if (isArchived && !includeArchived && !idFilter) continue
      if (qLc) {
        const titleHit = (entry?.title || '').toLowerCase().includes(qLc) || c.id.toLowerCase().includes(qLc)
        if (!matches.has(c.id) && !titleHit) continue
      }
      const facts = inspectCandidate(c)
      const isLegacyWorker = !entry?.ownedByV3 && (facts.isWorker || LEGACY_WORKER_TITLE_RE.test(entry?.title || ''))
      if (isLegacyWorker && !idFilter) continue
      const createdMs = active.get(c.id.slice(0, 8)) || 0
      const activityMs = Math.max(facts.activityMs || 0, createdMs)
      const hasTmux = active.has(c.id.slice(0, 8))
      const isActive = hasTmux && (now - activityMs) < ACTIVE_MS
      const mergedEntry = entry || { cwd: facts.cwd }
      // Use real message activityMs (not raw mtimeMs) so idle permission/system lines don't bump sort order.
      const updatedMs = Math.max(facts.activityMs || 0, Date.parse(entry?.updatedAt || '') || 0) || c.mtimeMs
      const sessionObj = {
        id: c.id,
        agent: c.agent,
        title: entry?.title || facts.title || c.id.slice(0, 8),
        cwd: entry?.cwd || facts.cwd || '',
        updatedAt: new Date(updatedMs).toISOString(),
        isActive,
        hasTmux,
        hasFrontPage: linksService.hasFrontPage(mergedEntry),
        hasLinks: !!entry?.links?.length,
        autopilot: entry?.autopilot || null,
        isSidecarPeer: Boolean(entry?.isSidecarPeer),
        automated: Boolean(entry?.automated),
        archived: isArchived,
        sidecars: nestedSidecars.get(c.id) || [],
        match: matches.get(c.id) || null,
      }
      const isProgrammaticSubcall = !entry?.ownedByV3 && Boolean(facts.isSubcall)
      if (isProgrammaticSubcall && !idFilter && !qLc) {
        subcalls.push({ cwd: sessionObj.cwd, role: facts.subcallRole || c.agent, session: sessionObj })
        continue
      }
      results.push(sessionObj)
      if (!qLc && !idFilter && !includeArchived && results.length >= limit * 2) break
    }

    // Include newly-spawned v3 chats that haven't written a JSONL line yet
    for (const [id, entry] of Object.entries(meta)) {
      if (seen.has(id)) continue
      if (entry?.standby && !idFilter) continue
      if (entry?.archived && !includeArchived && !idFilter) continue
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
        hasLinks: !!entry.links?.length,
        autopilot: entry.autopilot || null,
        isSidecarPeer: Boolean(entry.isSidecarPeer),
        automated: Boolean(entry.automated),
        archived: Boolean(entry.archived),
        sidecars: nestedSidecars.get(id) || [],
        match: null,
      })
    }

    attachSubcallsToParents(results, subcalls, config.home)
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

  // Probe only the open workspace. A tab badge needs no patch contents
  // and must not block chat streams or take a write lock on the index.
  async function gitDiff(sessionId, summary = false) {
    const empty = summary ? { changed: false } : { isGit: false, files: [], diff: '' }
    let cwd = chatsState.read()[sessionId]?.cwd
    if (!cwd) {
      if (!latestFiles) collectCandidates()
      const file = latestFiles.get(sessionId)
      if (file) cwd = inspectCandidate(file).cwd
    }
    if (!cwd || !fs.existsSync(cwd)) return empty
    const git = async (...args) => (await run('git', ['--no-optional-locks', '-C', cwd, ...args],
      { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 8000, env: { ...process.env, LC_ALL: 'C' } })).stdout
    try {
      const status = await git('status', '--porcelain')
      if (summary) return { changed: !!status }
      const root = (await git('rev-parse', '--show-toplevel')).trim()
      const diff = await git('diff', '--no-color', '--no-ext-diff')
      const files = status.split('\n').filter(Boolean).map(l => ({ status: l.slice(0, 2).trim(), path: l.slice(3).trim() }))
      return { isGit: true, root, files, diff: diff.slice(0, 120_000) }
    } catch (error) {
      if (error.code === 'ENOENT' || error.stderr?.includes('not a git repository')) return empty
      console.warn('[workspace] git status or diff failed', error.code)
      throw new Error('Could not read the workspace changes.')
    }
  }

  function reapIdle({ active = activeTmuxSessions(), now = Date.now(), dispose = killIfStillIdle } = {}) {
    if (!active.size) return 0
    const meta = chatsState.read()
    const ids = new Map()
    // tmux names are abbreviated. A collision makes ownership ambiguous.
    for (const id of Object.keys(meta)) {
      const prefix = id.slice(0, 8)
      ids.set(prefix, ids.has(prefix) ? null : id)
    }
    const cutoff = now - config.idleMs
    let reaped = 0
    for (const [prefix, created] of active) {
      const id = ids.get(prefix)
      if (!id || !created || created >= cutoff || isSending(id)) continue
      const entry = meta[id]
      if (!entry || (config.reapOwnedOnly && !entry.ownedByV3) || entry.autopilot?.enabled || entry.standby) continue
      const updated = entry.updatedAt == null ? 0 : Date.parse(entry.updatedAt)
      if (!Number.isFinite(updated) || updated >= cutoff) continue
      try {
        const adapter = getAdapter(entry.agent)
        const fpath = adapter?.transcriptPath(id, entry, config)
        const result = inspectIdle({ adapter, fpath, created, updated, now, idleMs: config.idleMs })
        if (!result.reap) continue
        const unchanged = () => !isSending(id) &&
          JSON.stringify(chatsState.read()[id]) === JSON.stringify(entry) && sameTranscript(fpath, result.stat)
        if (dispose(id, created, cutoff, unchanged)) {
          console.info('[reap] closed idle terminal', prefix, entry.agent,
            'lastWrite=' + new Date(result.stat.mtimeMs).toISOString(), 'cutoff=' + new Date(cutoff).toISOString())
          reaped++
        }
      } catch (e) {
        console.warn('[reap] keeping terminal', prefix, e.code || e.message)
      }
    }
    return reaped
  }

  return { collectCandidates, listSessions, sessionModels, exportMarkdown, gitDiff, reapIdle, flushFactsCache: () => factsCache.flush() }
}
