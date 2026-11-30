import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createJsonState, isRecord } from '../state.js'
import { httpError } from '../config.js'

const ROLE_RE = /^[A-Za-z0-9._-]{1,40}$/
const MAX_MSG_CHARS = 16_000

export function createSidecarService({ dir, spawnPeer, sendToChat, killPeer, isDriverAlive = () => true, defaultAgent = 'claude' }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const groupsState = createJsonState({
    file: path.join(dir, 'groups.json'),
    defaultValue: {},
    validate: isRecord,
  })
  const sseClients = new Map() // groupId -> Set<res>

  const chatFile = (id) => path.join(dir, id, 'chat.jsonl')

  function assertRole(role, existing = []) {
    if (!role || !ROLE_RE.test(role)) throw httpError(400, `invalid role: ${role}`)
    if (role === 'all') throw httpError(400, '"all" is reserved for broadcast')
    if (existing.includes(role)) throw httpError(400, `duplicate role: ${role}`)
  }

  function listGroups() {
    return Object.values(groupsState.read()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  }

  function getGroup(id) {
    return groupsState.read()[id] || null
  }

  function readThread(id) {
    try {
      return fs.readFileSync(chatFile(id), 'utf8').split('\n').filter(Boolean)
        .map(l => { try { return JSON.parse(l) } catch { return null } })
        .filter(m => m && Number.isSafeInteger(m.seq) && typeof m.to === 'string')
    } catch { return [] }
  }

  function driverForPeer(sessionId) {
    for (const g of listGroups()) {
      if (g.status !== 'active') continue
      const isPeer = g.members.some(m => m.spawned && m.sessionId === sessionId)
      if (!isPeer) continue
      const driver = g.members.find(m => !m.spawned)
      if (driver) return driver.sessionId
    }
    return null
  }

  function gcIfDriverGone(group) {
    const driver = group?.members?.find(m => !m.spawned)
    if (!driver || isDriverAlive(driver.sessionId)) return false
    deleteGroup(group.id)
    return true
  }

  const boundErrors = new WeakSet()

  function safeWrite(res, chunk, clients) {
    if (!res || res.writableEnded || res.destroyed) { clients?.delete(res); return false }
    if (!boundErrors.has(res)) {
      boundErrors.add(res)
      res.on?.('error', () => clients?.delete(res))
    }
    try { res.write(chunk); return true }
    catch { clients?.delete(res); return false }
  }

  function broadcast(groupId, msg) {
    const clients = sseClients.get(groupId)
    if (!clients?.size) return
    const chunk = `event: message\ndata: ${JSON.stringify(msg)}\n\n`
    for (const res of clients) safeWrite(res, chunk, clients)
  }

  function primingPrompt({ groupId, selfRole, roster, task }) {
    const others = roster.filter(r => r !== selfRole)
    return [
      `You are a Feather sidecar peer. Group: ${groupId}. Your role: "${selfRole}". Other members: ${others.join(', ') || '(none)'}.`,
      `Message one peer: sidecar post --group ${groupId} --to <role> "..."`,
      others.length > 1 ? `Message everyone: sidecar post --group ${groupId} --to all "..."` : '',
      `Read thread: sidecar read --group ${groupId}`,
      task ? `\nTask:\n${task}` : '\nWait for a message, then collaborate.',
    ].filter(Boolean).join('\n')
  }

  async function createGroup({ driverSessionId, driverRole = 'driver', cwd, task = '', agent = defaultAgent, peers: rawPeers }) {
    if (!driverSessionId) throw httpError(400, 'driverSessionId is required')
    const specs = Array.isArray(rawPeers) && rawPeers.length ? rawPeers : [{ role: 'peer', agent, task }]
    const roles = []
    assertRole(driverRole, roles); roles.push(driverRole)
    const peers = specs.map(p => {
      const role = p.role || 'peer'
      assertRole(role, roles); roles.push(role)
      return { id: randomUUID(), role, agent: p.agent || agent, model: p.model || '', task: p.task || task || '' }
    })
    const groupId = randomUUID()
    const members = [
      { sessionId: driverSessionId, role: driverRole, spawned: false },
      ...peers.map(p => ({ sessionId: p.id, role: p.role, agent: p.agent, spawned: true })),
    ]
    fs.mkdirSync(path.join(dir, groupId), { recursive: true, mode: 0o700 })
    fs.closeSync(fs.openSync(chatFile(groupId), 'a'))
    const group = { id: groupId, members, task, status: 'active', seq: 0, createdAt: Date.now() }
    groupsState.update(all => ({ ...all, [groupId]: group }))

    const roster = members.map(m => m.role)
    for (const p of peers) {
      void spawnPeer({
        id: p.id, cwd, agent: p.agent, model: p.model, title: `Sidecar: ${p.role}`,
        sidecar: { groupId, role: p.role, peers: roster.filter(r => r !== p.role) },
        openingPrompt: primingPrompt({ groupId, selfRole: p.role, roster, task: p.task }),
      }).catch(err => console.warn(`[sidecar] peer ${p.role} launch failed: ${err.message}`))
    }
    return { group, peers: peers.map(p => ({ role: p.role, sessionId: p.id, agent: p.agent })) }
  }

  async function addPeer(groupId, { role = 'peer', agent = defaultAgent, model = '', cwd, task = '' }) {
    const group = getGroup(groupId)
    if (!group || group.status !== 'active') throw httpError(404, 'active sidecar group not found')
    assertRole(role, group.members.map(m => m.role))
    const pid = randomUUID()
    let updated
    groupsState.update(all => {
      const g = all[groupId]
      updated = { ...g, members: [...g.members, { sessionId: pid, role, agent, spawned: true }] }
      return { ...all, [groupId]: updated }
    })
    const roster = updated.members.map(m => m.role)
    void spawnPeer({
      id: pid, cwd, agent, model, title: `Sidecar: ${role}`,
      sidecar: { groupId, role, peers: roster.filter(r => r !== role) },
      openingPrompt: primingPrompt({ groupId, selfRole: role, roster, task }),
    }).catch(err => console.warn(`[sidecar] addPeer ${role} failed: ${err.message}`))
    return { ok: true, role, sessionId: pid, agent }
  }

  function removePeer(groupId, role) {
    const group = getGroup(groupId)
    if (!group) throw httpError(404, 'group not found')
    const member = group.members.find(m => m.role === role)
    if (!member) throw httpError(404, `no member with role ${role}`)
    if (!member.spawned) throw httpError(400, 'cannot remove the driver')
    killPeer(member.sessionId)
    groupsState.update(all => ({ ...all, [groupId]: { ...all[groupId], members: all[groupId].members.filter(m => m.role !== role) } }))
    return { ok: true }
  }

  function deleteGroup(groupId) {
    const group = getGroup(groupId)
    if (!group) throw httpError(404, 'group not found')
    for (const m of group.members) if (m.spawned) killPeer(m.sessionId)
    groupsState.update(all => ({ ...all, [groupId]: { ...all[groupId], status: 'done' } }))
    sseClients.delete(groupId)
    return { ok: true }
  }

  function resolveGroupForSender(groupId, prefix, to) {
    if (groupId) return getGroup(groupId)
    if (!prefix) return null
    const matches = listGroups().filter(g => g.status === 'active' && g.members.some(m => m.sessionId.slice(0, 8) === prefix))
    if (matches.length <= 1) return matches[0] || null
    if (to && to !== 'all') {
      const first = String(to).split(',')[0].trim()
      const narrowed = matches.filter(g => g.members.some(m => m.role === first))
      if (narrowed.length === 1) return narrowed[0]
    }
    return null
  }

  function postMessage({ groupId, group: groupAlias, fromPrefix, from, to, text }) {
    if (typeof to !== 'string' || !to || typeof text !== 'string' || !text) throw httpError(400, 'to and text are required')
    if (text.length > MAX_MSG_CHARS) throw httpError(413, `sidecar message exceeds ${MAX_MSG_CHARS} chars`)
    const group = resolveGroupForSender(groupId || groupAlias, fromPrefix, to)
    if (!group || group.status !== 'active') throw httpError(404, 'no active sidecar group found (pass --group if in multiple)')
    if (gcIfDriverGone(group)) throw httpError(410, 'sidecar driver session is no longer active')
    const inferred = fromPrefix ? group.members.find(m => m.sessionId.slice(0, 8) === fromPrefix)?.role : null
    const fromRole = from || inferred || 'driver'

    const targets = to === 'all'
      ? group.members.filter(m => m.role !== fromRole)
      : [...new Set(to.split(',').map(s => s.trim()).filter(Boolean))]
          .filter(r => r !== fromRole)
          .map(r => {
            const m = group.members.find(x => x.role === r)
            if (!m) throw httpError(400, `unknown recipient role: ${r}`)
            return m
          })
    if (!targets.length) throw httpError(400, `no recipients for "${to}"`)

    let seq
    groupsState.update(all => {
      const g = all[group.id]
      seq = (g.seq || 0) + 1
      return { ...all, [group.id]: { ...g, seq } }
    })
    const record = { ts: Date.now(), seq, from: fromRole, to, text }
    fs.appendFileSync(chatFile(group.id), JSON.stringify(record) + '\n')
    broadcast(group.id, record)

    const envelope = `[feather-sidecar ${group.id} ${seq} ${fromRole}] ${JSON.stringify(text)}`
    for (const t of targets) {
      void sendToChat(t.sessionId, envelope).catch(err => console.warn(`[sidecar] deliver to ${t.role} failed: ${err.message}`))
    }
    return { ok: true, group: group.id, seq, message: record }
  }

  function handleStream(req, res) {
    const id = req.params.id
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    if (!sseClients.has(id)) sseClients.set(id, new Set())
    const clients = sseClients.get(id)
    clients.add(res)
    if (safeWrite(res, 'event: connected\ndata: {}\n\n', clients)) {
      for (const m of readThread(id)) {
        if (!safeWrite(res, `event: message\ndata: ${JSON.stringify(m)}\n\n`, clients)) break
      }
    }
    const hb = setInterval(() => { if (!safeWrite(res, 'event: heartbeat\ndata: {}\n\n', clients)) clearInterval(hb) }, 15_000)
    hb.unref?.()
    res.on('close', () => { clearInterval(hb); clients.delete(res) })
    res.on('error', () => { clearInterval(hb); clients.delete(res) })
  }

  return { listGroups, getGroup, readThread, createGroup, addPeer, removePeer, deleteGroup, postMessage, handleStream, driverForPeer, gcIfDriverGone }
}
