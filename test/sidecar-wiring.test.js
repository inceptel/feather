import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import agy from '../server/harnesses/agy.js'
import claude from '../server/harnesses/claude.js'
import codex from '../server/harnesses/codex.js'
import { readLatestMessages } from '../server/core/stream.js'
import { DRIVER, claudeUser, settle, wired } from './sidecar-rig.js'

// These tests run the production wiring end to end. Only tmux and the clock are stand-ins.
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 5)) }
const later = async (s, times = 1) => { for (let i = 0; i < times; i++) { s.clock += 65_000; await s.deliveries.tick() } }
const receipts = (s) => Object.values(JSON.parse(fs.readFileSync(path.join(s.root, 'sidecars', 'deliveries.json'), 'utf8')))
const delivery = (s, gid, seq) => s.sidecar.readThread(gid).find(m => m.seq === seq).delivery

const agyStep = (n, type, content) => ({ step_index: n, type, content, created_at: new Date().toISOString() })
const agyInput = (n, text) => agyStep(n, 'USER_INPUT', `<USER_REQUEST>\n${text}\n</USER_REQUEST>`)
const codexUser = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
const codexEvent = (type, turn) => ({ type: 'event_msg', payload: { type, turn_id: turn, last_agent_message: 'ok' } })

async function onePeer(s, agent) {
  const made = await s.sidecar.createGroup({ driverSessionId: DRIVER, cwd: s.root, peers: [{ role: 'p1', agent }] })
  return { gid: made.group.id, id: made.peers[0].sessionId }
}

test('AGY: two queued posts joined with no newline both count as delivered, with no second paste', async (t) => {
  const s = wired(t, { adapter: agy })
  const { gid, id } = await onePeer(s, 'agy')
  await until(() => s.pastes.length === 1)
  s.append(id, agyInput(1, s.pastes[0].text), agyStep(2, 'PLANNER_RESPONSE', 'Understood.'))
  await s.deliveries.tick()
  assert.deepEqual(s.sidecar.openingStatus(gid), [{ to: 'p1', status: 'delivered' }])

  s.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'first "quoted" job' })
  s.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'second job' })
  await until(() => s.pastes.length === 3)
  // AGY hands both queued messages to the model as one input, back to back.
  s.append(id, agyInput(3, s.pastes[1].text + s.pastes[2].text), agyStep(4, 'PLANNER_RESPONSE', 'Both done.'))
  await later(s, 5)
  assert.equal(s.pastes.length, 3)
  assert.deepEqual([delivery(s, gid, 1), delivery(s, gid, 2)], [[{ to: 'p1', status: 'delivered' }], [{ to: 'p1', status: 'delivered' }]])
})

test('Codex: a new turn that has started is not idle, even before its first words', async (t) => {
  const s = wired(t)
  const { gid, id } = await onePeer(s, 'codex')
  await until(() => s.pastes.length === 1)
  s.append(id, codexUser(s.pastes[0].text), codexEvent('task_complete', 't0'))
  await s.deliveries.tick()

  s.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'next job' })
  await until(() => s.pastes.length === 2)
  // The post is not in the transcript. Codex has just begun a turn on other work.
  s.append(id, codexEvent('task_started', 't1'))
  await later(s, 5)
  assert.equal(s.pastes.length, 2, 'an older task_complete is not proof once a new turn has started')
  assert.deepEqual(delivery(s, gid, 1), [{ to: 'p1', status: 'waiting' }])
  const shown = readLatestMessages(s.tpath(id), codex, 50)
  assert.deepEqual([shown.messages.length, shown.turnEnded], [1, false], 'the turn start is not rendered in chat')

  // That turn ends and the post is still missing: now a retry is safe.
  s.append(id, codexEvent('task_complete', 't1'))
  await later(s)
  assert.equal(s.pastes.length, 3)
  s.append(id, codexUser(s.pastes[2].text))
  await s.deliveries.tick()
  assert.deepEqual(delivery(s, gid, 1), [{ to: 'p1', status: 'delivered' }])
})

test('Claude: a fresh peer that was not ready gets its opening prompt once it has started, exactly once', async (t) => {
  const s = wired(t, { adapter: claude })
  s.started = false
  const made = await s.sidecar.createGroup({ driverSessionId: DRIVER, cwd: s.root, peers: [{ role: 'p1', agent: 'claude' }, { role: 'p2', agent: 'claude' }] })
  const gid = made.group.id
  const [id, gone] = made.peers.map(p => p.sessionId)
  await until(() => s.startChecks === 2)
  await settle() // the two first sends end on the failed startup gate
  await later(s) // still not started: the check runs again and nothing is typed
  assert.equal(s.startChecks, 4)
  assert.deepEqual([s.pastes.length, receipts(s).map(d => d.attempts)], [0, [0, 0]])

  // The agent comes up. One peer has left the group meanwhile.
  s.sidecar.removePeer(gid, 'p2')
  s.started = true
  await later(s)
  assert.deepEqual(s.pastes.map(p => p.id), [id], 'the removed peer gets nothing')
  assert.match(s.pastes[0].text, /^You are a Feather sidecar peer\./)
  assert.equal(s.startChecks, 5, 'the startup check ran again, under the lock, before the first paste')

  // After a paste there is no proof the peer is idle (no transcript yet), so no second paste.
  await later(s, 5)
  assert.equal(s.pastes.length, 1)
  assert.deepEqual(s.sidecar.openingStatus(gid), [{ to: 'p1', status: 'waiting' }])
  s.append(id, claudeUser(s.pastes[0].text))
  await s.deliveries.tick()
  assert.deepEqual(s.sidecar.openingStatus(gid), [{ to: 'p1', status: 'delivered' }])
  assert.equal(s.pastes.length, 1)
})
