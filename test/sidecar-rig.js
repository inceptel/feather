import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import claude from '../server/harnesses/claude.js'
import codex from '../server/harnesses/codex.js'
import { createJsonState, isRecord } from '../server/state.js'
import { readLatestMessages } from '../server/core/stream.js'
import { createChatSender } from '../server/core/chat-send.js'
import { createSidecarStack } from '../server/core/sidecar-setup.js'
import { createSidecarService } from '../server/core/sidecar.js'
import { createSidecarDelivery } from '../server/core/sidecar-delivery.js'

export const DRIVER = 'drv-11111111'
export const MIN = 60_000

// Transcript lines in each harness's own format.
export const claudeUser = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
export const claudeQueued = (text) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: text })
export const claudeAttachment = (text) => JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: text } })
export const claudeToolEcho = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } })
export const claudeModel = (text) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
export const agyInput = (text) => JSON.stringify({ step_index: 3, type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` })

// A sidecar service on real receipt files and real transcript files. The only
// stand-ins are the tmux paste, the clock and the idle signal.
export function rig(t, { adapters = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-delivery-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'sidecars')
  const r = { root, dir, pastes: [], logs: [], busy: new Set(), clock: Date.now(), onPaste: null, sendError: null }
  r.tpath = (id) => path.join(root, `${id}.jsonl`)
  r.append = (id, ...lines) => fs.appendFileSync(r.tpath(id), lines.map(l => l + '\n').join(''))
  r.receipts = () => Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'deliveries.json'), 'utf8')))
  r.pastesTo = (id) => r.pastes.filter(p => p.id === id)
  r.sendToChat = async (id, text, opts = {}) => {
    if (r.sendError) throw r.sendError
    if (opts.beforeSend && !(await opts.beforeSend())) return { ok: false, cancelled: true }
    r.pastes.push({ id, text, opts })
    r.onPaste?.(id, text)
    return { ok: true }
  }
  r.boot = () => {
    let sidecar
    const deliveries = createSidecarDelivery({
      file: path.join(dir, 'deliveries.json'),
      sendToChat: (...args) => r.sendToChat(...args),
      transcriptFor: (id) => ({ path: r.tpath(id), adapter: adapters[id] || claude }),
      isIdle: (id) => !r.busy.has(id),
      membership: (groupId, id) => sidecar.membership(groupId, id),
      isCommitted: (d) => d.kind === 'opening' ? sidecar.membership(d.groupId, d.sessionId) === 'member' : sidecar.hasPost(d.groupId, d.seq),
      now: () => r.clock,
      log: (msg) => r.logs.push(msg),
    })
    sidecar = createSidecarService({ dir, deliveries, spawnPeer: r.spawnPeer || (async () => {}), killPeer: () => {} })
    return { sidecar, deliveries }
  }
  Object.assign(r, r.boot())
  return r
}

export const settle = () => new Promise(resolve => setImmediate(resolve))

// A group with one peer whose opening prompt has already arrived.
export async function groupWith(r, peers = [{ role: 'p1', agent: 'claude' }]) {
  const made = await r.sidecar.createGroup({ driverSessionId: DRIVER, cwd: r.root, peers })
  await settle()
  for (const p of made.peers) r.append(p.sessionId, claudeUser(r.pastesTo(p.sessionId)[0].text))
  await r.deliveries.tick()
  r.pastes.length = 0
  return { gid: made.group.id, ids: made.peers.map(p => p.sessionId) }
}

export const statusOf = (r, gid, seq) => r.sidecar.readThread(gid).find(m => m.seq === seq).delivery

// The production wiring: the sidecar stack on the real send path, with a real
// adapter, real transcript files and the real transcript reader. The stand-ins
// are tmux (paste, liveness, startup checks) and the clock.
export function wired(t, { adapter = codex, readOnly = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-wired-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const state = (name) => createJsonState({ file: path.join(root, name), defaultValue: {}, validate: isRecord })
  const s = { root, pastes: [], clock: Date.now(), started: true, startChecks: 0, tpath: (id) => path.join(root, `${id}.jsonl`) }
  s.append = (id, ...items) => fs.appendFileSync(s.tpath(id), items.map(x => (typeof x === 'string' ? x : JSON.stringify(x)) + '\n').join(''))
  const hasStarted = async () => { s.startChecks++; return s.started }
  const gates = new Map()
  const sender = createChatSender({
    config: {}, chatsState: state('chats.json'), receiptsState: state('receipts.json'), readyPromises: gates,
    resolveAdapter: () => ({ ...adapter, waitUntilReady: adapter.waitUntilReady && hasStarted, ensureInputReady: undefined }),
    resumeChatProcess: () => {}, watchWhenReady: () => true, tmuxIsActiveImpl: () => true,
    deliverToTmuxImpl: async (id, text) => { s.pastes.push({ id, text }); return { observed: true } },
    waitForPaneSettledImpl: hasStarted,
  })
  const chats = {
    sendToChat: sender.sendToChat,
    resolveTranscriptPath: s.tpath,
    resolveAdapter: () => adapter,
    getMessages: (id, limit) => readLatestMessages(s.tpath(id), adapter, limit),
    // Like a real spawn: it returns while the agent is still starting. The first
    // send waits for the startup gate, and the gate is cleared once it resolves.
    createChat: async ({ id }) => {
      const gate = new Promise(resolve => setImmediate(resolve)).then(hasStarted)
      gates.set(id, gate)
      gate.then(() => gates.delete(id))
    },
    deleteChat: () => {},
  }
  Object.assign(s, createSidecarStack({ config: { sidecarsDir: path.join(root, 'sidecars'), defaultAgent: adapter.id, readOnly }, chats, isTmuxActive: () => true, now: () => s.clock }))
  return s
}
