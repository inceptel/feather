import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DRIVER, MIN, claudeModel, claudeUser, groupWith, rig, settle, statusOf, wired } from './sidecar-rig.js'

const notRoot = process.getuid?.() !== 0
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))

test('an unreadable transcript defers the retry: a delivered message is not pasted again', { skip: !notRoot }, async (t) => {
  const r = rig(t)
  const { gid, ids: [id] } = await groupWith(r)
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'already there' })
  await settle()
  r.append(id, claudeUser(r.pastesTo(id)[0].text), claudeModel('done'))
  fs.chmodSync(r.tpath(id), 0o000)

  for (let i = 0; i < 6; i++) { r.clock += 2 * MIN; await r.deliveries.tick() }
  assert.equal(r.pastesTo(id).length, 1)
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'waiting' }])
  assert.equal(r.logs.filter(l => l.includes('could not read the transcript')).length, 1)

  fs.chmodSync(r.tpath(id), 0o600)
  await r.deliveries.tick()
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'delivered' }])
  assert.equal(r.pastesTo(id).length, 1)
})

test('a receipt left by a crash before the post was accepted is dropped at boot, never sent', async (t) => {
  const r = rig(t)
  const { gid, ids: [id] } = await groupWith(r)
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'accepted' })
  await settle()
  // The process dies after the receipt is saved and before the thread line is written.
  r.deliveries.track([{ kind: 'post', groupId: gid, seq: 2, from: 'driver', senderId: DRIVER, to: 'p1', sessionId: id, text: 'never accepted' }])
  r.clock += 5 * MIN

  const next = r.boot()
  next.deliveries.start()
  t.after(() => next.deliveries.stop())
  for (let i = 0; i < 50 && r.pastesTo(id).length < 2; i++) await wait(10)
  await wait(30)
  assert.deepEqual(r.pastesTo(id).map(p => p.text.includes('never accepted')), [false, false], 'only the accepted post is retried')
  assert.deepEqual(r.receipts().filter(d => d.kind === 'post').map(d => d.seq), [1])
  assert.equal(r.logs.filter(l => l.includes('never accepted')).length, 1)
  assert.equal(r.pastesTo(DRIVER).length, 0, 'no failure notice for a post that never existed')
})

test('a corrupt receipt file does not crash the checks or the thread, and refuses new posts', async (t) => {
  const r = rig(t)
  const { gid } = await groupWith(r)
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'before' })
  await settle()
  fs.writeFileSync(path.join(r.dir, 'deliveries.json'), '{ not json')
  fs.rmSync(path.join(r.dir, 'deliveries.json.last-good'), { force: true })

  const next = r.boot()
  assert.doesNotThrow(() => next.deliveries.start())
  t.after(() => next.deliveries.stop())
  await assert.rejects(next.deliveries.tick(), 'the failure arrives as a rejection, not a synchronous throw')
  await wait(20)
  next.deliveries.stop(); next.deliveries.start()
  await wait(20)
  assert.equal(r.logs.filter(l => l.includes('delivery checks cannot run')).length, 1)
  assert.deepEqual(next.sidecar.readThread(gid).map(m => [m.text, m.delivery]), [['before', undefined]])
  assert.equal(r.logs.filter(l => l.includes('delivery status is unavailable')).length, 1)
  assert.throws(() => next.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'refused' }))
  assert.equal(next.sidecar.readThread(gid).length, 1)
})

test('the failure notice wakes a sleeping sender, and a notice that does not land is logged', async (t) => {
  const r = rig(t)
  const { gid, ids: [id] } = await groupWith(r)
  const realSend = r.sendToChat
  r.sendToChat = async (sid, text, opts = {}) => {
    if (sid !== DRIVER) return realSend(sid, text, opts)
    r.pastes.push({ id: sid, text, opts })
    return { ok: false, cancelled: true }
  }
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'hello?' })
  await settle()
  for (let i = 0; i < 5; i++) { r.clock += 2 * MIN; await r.deliveries.tick() }
  await settle()
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'failed' }])
  assert.equal(r.pastesTo(id).length, 3)
  assert.equal(r.pastesTo(DRIVER).length, 1)
  assert.equal(r.pastesTo(DRIVER)[0].opts.resume, undefined, 'the notice may resume the sender')
  assert.equal(r.logs.filter(l => l.includes('the sender was not told that message #1 to "p1" failed')).length, 1)
})

// The real wiring, on a real Codex transcript. Only tmux and the clock are stand-ins.
const codexUser = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
const codexSays = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })

test('a Codex turn that shows commentary but no task_complete is not idle: no second paste', async (t) => {
  const s = wired(t)
  const made = await s.sidecar.createGroup({ driverSessionId: DRIVER, cwd: s.root, peers: [{ role: 'cx', agent: 'codex' }] })
  const gid = made.group.id
  const id = made.peers[0].sessionId
  await settle()
  s.append(id, codexUser(s.pastes[0].text), { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't0', last_agent_message: 'ready' } })
  await s.deliveries.tick()

  // The post is typed in but not yet in the transcript. Codex is mid-turn on other work.
  s.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'cx', text: 'next job' })
  await settle()
  s.append(id, { type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } }, codexSays('Looking into it now.'))
  for (let i = 0; i < 5; i++) { s.clock += 65_000; await s.deliveries.tick() }
  assert.equal(s.pastes.length, 2, 'commentary text is not proof of an idle chat')
  assert.deepEqual(s.sidecar.readThread(gid)[0].delivery, [{ to: 'cx', status: 'waiting' }])

  // The turn ends without the post in the transcript: now a retry is safe.
  s.append(id, { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'done' } })
  s.clock += 65_000
  await s.deliveries.tick()
  assert.equal(s.pastes.length, 3)
  s.append(id, codexUser(s.pastes[2].text))
  await s.deliveries.tick()
  assert.deepEqual(s.sidecar.readThread(gid)[0].delivery, [{ to: 'cx', status: 'delivered' }])
})

test('a read-only instance does not check or retry anything', async (t) => {
  const s = wired(t, { readOnly: true })
  const made = await s.sidecar.createGroup({ driverSessionId: DRIVER, cwd: s.root, peers: [{ role: 'cx', agent: 'codex' }] })
  await settle()
  s.clock += 10 * MIN
  s.deliveries.start()
  t.after(() => s.deliveries.stop())
  await wait(50)
  assert.equal(s.pastes.length, 1)
  assert.deepEqual(s.sidecar.openingStatus(made.group.id), [{ to: 'cx', status: 'waiting' }])
})
