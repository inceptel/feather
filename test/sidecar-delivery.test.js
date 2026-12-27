import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import claude from '../server/harnesses/claude.js'
import agy from '../server/harnesses/agy.js'
import codex from '../server/harnesses/codex.js'
import omp from '../server/harnesses/omp.js'
import { containsSent, postEnvelope } from '../server/core/sidecar-delivery.js'
import { DRIVER, MIN, agyInput, claudeAttachment, claudeModel, claudeQueued, claudeToolEcho, claudeUser, groupWith, rig, settle, statusOf } from './sidecar-rig.js'

test('transcript detectors accept typed input only: no tool echoes, model text or quoted envelopes', () => {
  const env = postEnvelope('g1', 7, 'driver', 'do the thing')
  const hit = (adapter, line) => adapter.userInputTexts(line).some(text => containsSent(text, env))

  assert.ok(hit(claude, claudeUser(env)))
  assert.ok(hit(claude, claudeUser(`\n\n<pasted_content id="ab12">\n${env}\n</pasted_content>`)))
  assert.ok(hit(claude, claudeQueued(env)), 'queued while busy')
  assert.ok(hit(claude, claudeAttachment(env)), 'queued_command attachment')
  assert.ok(!hit(claude, claudeToolEcho(env)), 'tool output is not input')
  assert.ok(!hit(claude, claudeModel(env)), 'model text is not input')
  assert.ok(!hit(claude, JSON.stringify({ type: 'queue-operation', operation: 'dequeue', content: env })))
  assert.ok(!hit(claude, JSON.stringify({ type: 'user', isSidechain: true, message: { content: env } })), 'subagent lines are not input')
  assert.ok(!hit(claude, claudeUser(`please look at ${env}`)), 'an envelope quoted mid-line is not a delivery')
  assert.ok(!hit(claude, claudeUser(postEnvelope('g1', 8, 'driver', `re: ${env}`))), 'an envelope quoted inside another message')

  // A cut-off copy is not a delivery: the whole text must be there.
  assert.ok(!hit(claude, claudeUser(env.slice(0, -6))), 'truncated body')
  const other = postEnvelope('g1', 8, 'p2', 'say "hi" \\ bye')
  assert.ok(hit(agy, agyInput(env + other)) && hit(agy, agyInput(other + env)) && hit(agy, agyInput(other + ' ' + other + env)), 'AGY can join queued messages with no newline')
  assert.ok(!hit(agy, agyInput(other.slice(0, -1) + env)), 'text after an unfinished message is a quote, not a delivery')
  assert.ok(!hit(agy, agyInput('see ' + other + env)), 'text after anything but complete messages is a quote')
  const opening = 'You are a Feather sidecar peer. Group: g1. Your role: "p1".\nRead thread: sidecar read --group g1\n\nTask:\nreview the plan'
  assert.ok(claude.userInputTexts(claudeUser(opening)).some(text => containsSent(text, opening)))
  assert.ok(!claude.userInputTexts(claudeUser(opening.split('\n')[0])).some(text => containsSent(text, opening)), 'first line only')

  const bundle = agyInput([postEnvelope('g1', 6, 'p2', 'a'), env, postEnvelope('g1', 8, 'p2', 'c')].join('\n'))
  assert.ok(hit(agy, bundle), 'AGY puts queued messages into one input, one per line')
  assert.ok(!hit(agy, JSON.stringify({ type: 'PLANNER_RESPONSE', content: env })))

  assert.ok(hit(codex, JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: env }] } })))
  assert.ok(!hit(codex, JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: env } })))
  assert.ok(hit(omp, JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: env }] } })))
  assert.ok(!hit(omp, JSON.stringify({ type: 'message', message: { role: 'toolResult', content: [{ type: 'text', text: env }] } })))
})


test('a post records its recipients before it is accepted, and is refused when it cannot', async (t) => {
  const r = rig(t)
  const { gid, ids } = await groupWith(r, [{ role: 'p1', agent: 'claude' }, { role: 'p2', agent: 'claude' }])

  // The record is on disk before the paste runs.
  let onDiskAtPaste = null
  r.onPaste = () => { onDiskAtPaste ??= r.receipts().filter(d => d.kind === 'post').map(d => `${d.to}:${d.status}:${d.attempts}`) }
  const res = r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'all', text: 'hello' })
  assert.equal(res.ok, true)
  assert.deepEqual(r.receipts().filter(d => d.kind === 'post').map(d => d.sessionId).sort(), [...ids].sort())
  await settle()
  assert.deepEqual(onDiskAtPaste, ['p1:waiting:1', 'p2:waiting:1'])
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'waiting' }, { to: 'p2', status: 'waiting' }])
  assert.equal(r.pastes.length, 2)

  // The thread line cannot be written: the post fails and leaves no receipt behind.
  const thread = path.join(r.dir, gid, 'chat.jsonl')
  fs.chmodSync(thread, 0o400)
  const before = r.receipts().length
  if (process.getuid?.() !== 0) {
    assert.throws(() => r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'lost?' }), /EACCES/)
    assert.equal(r.receipts().length, before)
  }
  fs.chmodSync(thread, 0o600)

  // The receipt file cannot be written: the post fails and the thread gets no line.
  fs.rmSync(path.join(r.dir, 'deliveries.json'))
  fs.mkdirSync(path.join(r.dir, 'deliveries.json'))
  const lines = fs.readFileSync(thread, 'utf8')
  assert.throws(() => r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'not accepted' }))
  assert.equal(fs.readFileSync(thread, 'utf8'), lines)
  await settle()
  assert.equal(r.pastes.length, 2, 'nothing was pasted for the refused posts')
})


test('a busy recipient is never pasted twice: Claude queue records and an AGY bundle confirm delivery', async (t) => {
  const r = rig(t)
  const { gid, ids: [claudeId, agyId] } = await groupWith(r, [{ role: 'c', agent: 'claude' }, { role: 'a', agent: 'agy' }])
  r.busy.add(claudeId).add(agyId)

  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'all', text: 'one' })
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'all', text: 'two' })
  await settle()
  assert.equal(r.pastes.length, 4)
  const [one, two] = r.pastesTo(claudeId).map(p => p.text)

  // Both stay busy for ten minutes. Nothing is in the transcripts yet. No paste repeats.
  for (let i = 0; i < 10; i++) { r.clock += MIN; await r.deliveries.tick() }
  assert.equal(r.pastes.length, 4)
  assert.deepEqual(statusOf(r, gid, 1).map(d => d.status), ['waiting', 'waiting'])

  // A tool echo and model text that repeat the envelope do not count.
  r.append(claudeId, claudeToolEcho(one), claudeModel(two))
  await r.deliveries.tick()
  assert.deepEqual(statusOf(r, gid, 1)[0], { to: 'c', status: 'waiting' })

  // Claude records the queued messages: one as an enqueue, one as a queued_command attachment.
  r.append(claudeId, claudeQueued(one), claudeAttachment(two))
  await r.deliveries.tick()
  assert.deepEqual([statusOf(r, gid, 1)[0], statusOf(r, gid, 2)[0]], [{ to: 'c', status: 'delivered' }, { to: 'c', status: 'delivered' }])
  assert.deepEqual(statusOf(r, gid, 1)[1], { to: 'a', status: 'waiting' })
})


test('an AGY bundle of queued messages confirms every message in it, with no second paste', async (t) => {
  const peerId = { value: null }
  const adapters = new Proxy({}, { get: (_, id) => id === peerId.value ? agy : claude })
  const r = rig(t, { adapters })
  const made = await r.sidecar.createGroup({ driverSessionId: DRIVER, cwd: r.root, peers: [{ role: 'a', agent: 'agy' }] })
  const gid = made.group.id
  const id = peerId.value = made.peers[0].sessionId
  await settle()
  r.busy.add(id)
  for (const text of ['one', 'two', 'three']) r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'a', text })
  await settle()
  const pasted = r.pastesTo(id).map(p => p.text)
  assert.equal(pasted.length, 4) // the opening prompt and three posts

  r.append(id, agyInput(pasted[0]), agyInput(pasted.slice(1).join('\n')))
  r.busy.clear()
  for (let i = 0; i < 5; i++) { r.clock += MIN; await r.deliveries.tick() }
  assert.deepEqual([1, 2, 3].map(seq => statusOf(r, gid, seq)), Array(3).fill([{ to: 'a', status: 'delivered' }]))
  assert.deepEqual(r.sidecar.openingStatus(gid), [{ to: 'a', status: 'delivered' }])
  assert.equal(r.pastesTo(id).length, 4)
})


test('restart recovery rereads transcripts for open receipts and resumes safe retries', async (t) => {
  const r = rig(t)
  const { gid, ids: [seenId, lostId] } = await groupWith(r, [{ role: 'seen', agent: 'claude' }, { role: 'lost', agent: 'claude' }])
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'all', text: 'before the restart' })
  await settle()
  assert.equal(r.pastes.length, 2)

  // The server stops. One recipient writes the message to its transcript while Feather is down.
  r.deliveries.stop()
  r.append(seenId, claudeUser(r.pastesTo(seenId)[0].text), claudeModel('working on it'))
  r.clock += 5 * MIN

  // A new process has only the files. Its first tick comes from start().
  const next = r.boot()
  next.deliveries.start()
  t.after(() => next.deliveries.stop())
  await settle(); await settle()
  for (let i = 0; i < 20 && next.sidecar.readThread(gid)[0].delivery.some(d => d.to === 'seen' && d.status === 'waiting'); i++) await new Promise(res => setTimeout(res, 10))
  assert.deepEqual(next.sidecar.readThread(gid)[0].delivery.find(d => d.to === 'seen'), { to: 'seen', status: 'delivered' })
  assert.equal(r.pastesTo(seenId).length, 1, 'a delivered message is not pasted again after a restart')

  // The other recipient is idle and never got it: one retry, counted on disk.
  for (let i = 0; i < 20 && r.pastesTo(lostId).length < 2; i++) await new Promise(res => setTimeout(res, 10))
  assert.equal(r.pastesTo(lostId).length, 2)
  assert.equal(r.pastesTo(lostId)[1].text, r.pastesTo(lostId)[0].text)
  assert.equal(r.receipts().find(d => d.sessionId === lostId && d.kind === 'post').attempts, 2)
})


test('retries are idempotent, stop when the text shows up, and fail once with one notice', async (t) => {
  const r = rig(t)
  const { gid, ids: [id] } = await groupWith(r)
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'are you there' })
  await settle()
  const env = r.pastesTo(id)[0].text

  // Too soon: no retry.
  r.clock += 30_000
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 1)

  // Due and idle: overlapping ticks make one retry, and the count is saved before the paste.
  r.clock += 31_000
  let attemptsAtPaste = null
  r.onPaste = () => { attemptsAtPaste = r.receipts().find(d => d.kind === 'post').attempts }
  await Promise.all([r.deliveries.tick(), r.deliveries.tick(), r.deliveries.tick()])
  assert.equal(r.pastesTo(id).length, 2)
  assert.equal(attemptsAtPaste, 2)
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 2)

  // Due again, but the recipient started a turn: wait.
  r.clock += 2 * MIN
  r.busy.add(id)
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 2)
  r.busy.clear()

  // A transcript that moved a moment ago also means "not idle".
  r.append(id, claudeModel('still typing'))
  fs.utimesSync(r.tpath(id), r.clock / 1000, r.clock / 1000)
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 2)

  // Third and last try, then failure: one notice to the sender, one log line.
  r.clock += 5 * MIN
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 3)
  r.clock += 5 * MIN
  await r.deliveries.tick()
  await r.deliveries.tick()
  r.clock += 60 * MIN
  await r.deliveries.tick()
  await settle()
  assert.equal(r.pastesTo(id).length, 3)
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'failed' }])
  const notices = r.pastesTo(DRIVER)
  assert.equal(notices.length, 1)
  assert.match(notices[0].text, new RegExp(`^\\[feather-sidecar ${gid} notice\\] .*message #1 to "p1".*still in the thread`))
  assert.equal(r.logs.filter(l => l.includes('failed')).length, 1)
  assert.equal(r.receipts().find(d => d.kind === 'post').text, undefined, 'a closed receipt drops the message text')

  // A late arrival does not reopen a failed receipt or trigger a paste.
  r.append(id, claudeUser(env))
  await r.deliveries.tick()
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'failed' }])
})

