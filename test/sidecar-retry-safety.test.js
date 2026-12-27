import test from 'node:test'
import assert from 'node:assert/strict'
import { DRIVER, MIN, claudeQueued, claudeUser, groupWith, rig, settle, statusOf } from './sidecar-rig.js'

test('a recipient that wakes up before the paste gets no retry, and the stopped try is not counted', async (t) => {
  const r = rig(t)
  const { gid, ids: [id] } = await groupWith(r)
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'p1', text: 'race' })
  await settle()
  const env = r.pastesTo(id)[0].text
  const realSend = r.sendToChat

  // The recipient becomes busy while the retry waits for the lock.
  r.clock += 2 * MIN
  r.sendToChat = async (...args) => { r.busy.add(id); return realSend(...args) }
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 1)
  // A try that stops at the last check is not a paste and is not counted as one.
  r.clock += 2 * MIN
  await r.deliveries.tick()
  assert.equal(r.receipts().find(d => d.kind === 'post').attempts, 1)
  r.sendToChat = realSend
  r.busy.clear()
  r.clock += 2 * MIN
  await r.deliveries.tick()
  r.clock += 2 * MIN
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 3, 'both retries are still available')
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'p1', status: 'waiting' }])
})

test('the last check under the send lock stops a retry when the text has arrived or the recipient left meanwhile', async (t) => {
  const r = rig(t)
  const { gid, ids: [id, goneId] } = await groupWith(r, [{ role: 'p1', agent: 'claude' }, { role: 'gone', agent: 'claude' }])
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'all', text: 'race' })
  await settle()
  const env = r.pastesTo(id)[0].text
  const realSend = r.sendToChat

  // The peer is removed while the last check is reading its transcript.
  r.clock += 2 * MIN
  r.sendToChat = async (sid, text, opts = {}) => {
    if (sid !== goneId) return realSend(sid, text, opts)
    const check = opts.beforeSend()
    r.sidecar.removePeer(gid, 'gone')
    return realSend(sid, text, { ...opts, beforeSend: () => check })
  }
  await r.deliveries.tick()
  await settle()
  assert.equal(r.pastesTo(goneId).length, 1, 'no paste to a peer that left during the check')
  assert.equal(r.pastesTo(id).length, 2)
  // A sleeping recipient that left is not woken up either.
  assert.equal(r.pastesTo(id)[1].opts.resume(), true)
  assert.equal(r.receipts().find(d => d.sessionId === goneId && d.kind === 'post').status, 'failed')
  r.sendToChat = realSend

  // The text lands in the transcript while the retry waits for the lock.
  r.clock += 2 * MIN
  r.sendToChat = async (...args) => { r.append(id, claudeQueued(env)); return realSend(...args) }
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 2)
  assert.deepEqual(statusOf(r, gid, 1).find(d => d.to === 'p1'), { to: 'p1', status: 'delivered' })
})


test('a failed start does not lose or blindly repeat the message; a recipient that left gets no retry', async (t) => {
  const r = rig(t)
  const { gid, ids: [stayId, leaveId] } = await groupWith(r, [{ role: 'stay', agent: 'claude' }, { role: 'leave', agent: 'claude' }])

  // The chat did not finish starting (503): nothing is pasted, and the receipt waits for a safe retry.
  r.sendError = Object.assign(new Error('Chat agent did not finish starting — please retry'), { status: 503 })
  r.sidecar.postMessage({ groupId: gid, from: 'driver', to: 'all', text: 'hi' })
  await settle()
  r.sendError = null
  assert.equal(r.pastes.length, 0)
  assert.equal(r.logs.filter(l => l.includes('did not finish starting')).length, 2)
  assert.deepEqual(statusOf(r, gid, 1).map(d => d.status), ['waiting', 'waiting'])

  // One peer leaves before the retry is due.
  r.sidecar.removePeer(gid, 'leave')
  r.clock += 2 * MIN
  await r.deliveries.tick()
  await settle()
  assert.equal(r.pastesTo(leaveId).length, 0)
  assert.equal(r.pastesTo(stayId).length, 1)
  assert.deepEqual(statusOf(r, gid, 1), [{ to: 'stay', status: 'waiting' }, { to: 'leave', status: 'failed' }])
  assert.equal(r.pastesTo(DRIVER).length, 1)
  assert.match(r.pastesTo(DRIVER)[0].text, /left the group/)

  // The group closes: open receipts end without a retry and without a notice to a closed group.
  r.sidecar.deleteGroup(gid)
  r.clock += 2 * MIN
  await r.deliveries.tick()
  await settle()
  assert.equal(r.pastesTo(stayId).length, 1)
  assert.equal(r.pastesTo(DRIVER).length, 1)
  assert.equal(r.receipts().find(d => d.sessionId === stayId && d.kind === 'post').status, 'failed')
})


test('opening prompts are tracked: sent after the peer starts, confirmed, retried, and reported when the launch fails', async (t) => {
  const r = rig(t)
  const started = []
  let failLaunch = false
  r.spawnPeer = async (opts) => {
    assert.equal(opts.openingPrompt, undefined, 'the prompt goes through the tracked path only')
    assert.equal(r.receipts().some(d => d.kind === 'opening' && d.sessionId === opts.id && d.status === 'waiting'), true, 'recorded before launch')
    if (failLaunch) throw new Error('tmux refused')
    started.push(opts.id)
  }
  Object.assign(r, r.boot())

  const made = await r.sidecar.createGroup({ driverSessionId: DRIVER, cwd: r.root, peers: [{ role: 'p1', agent: 'claude', task: 'review' }] })
  const gid = made.group.id
  const id = made.peers[0].sessionId
  await settle()
  assert.deepEqual(started, [id])
  assert.match(r.pastesTo(id)[0].text, new RegExp(`^You are a Feather sidecar peer\\. Group: ${gid}\\. Your role: "p1"\\.`))
  assert.deepEqual(r.sidecar.openingStatus(gid), [{ to: 'p1', status: 'waiting' }])

  // The prompt never shows up and the peer sits idle: one retry.
  r.clock += 2 * MIN
  await r.deliveries.tick()
  assert.equal(r.pastesTo(id).length, 2)
  r.append(id, claudeUser(r.pastesTo(id)[1].text))
  await r.deliveries.tick()
  assert.deepEqual(r.sidecar.openingStatus(gid), [{ to: 'p1', status: 'delivered' }])

  // A peer that cannot launch: failed, and the driver is told once.
  failLaunch = true
  const added = await r.sidecar.addPeer(gid, { role: 'p2', agent: 'claude', cwd: r.root })
  await settle(); await settle()
  assert.equal(r.pastesTo(added.sessionId).length, 0)
  assert.deepEqual(r.sidecar.openingStatus(gid).find(o => o.to === 'p2'), { to: 'p2', status: 'failed' })
  assert.equal(r.pastesTo(DRIVER).length, 1)
  assert.match(r.pastesTo(DRIVER)[0].text, /opening prompt for "p2".*did not start: tmux refused.*no instructions yet/)
  assert.doesNotMatch(r.pastesTo(DRIVER)[0].text, /in the thread/)
})
