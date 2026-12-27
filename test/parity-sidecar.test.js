import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createJsonState, isRecord } from '../server/state.js'
import { createSidecarService } from '../server/core/sidecar.js'
import { createSidecarDelivery } from '../server/core/sidecar-delivery.js'
import { createLinksService } from '../server/core/links.js'
import { createStreamHub } from '../server/core/stream.js'
import { buildSystemPrompt } from '../server/prompts.js'

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
const quietDeliveries = (root) => createSidecarDelivery({
  file: path.join(root, 'sidecars', 'deliveries.json'), sendToChat: async () => ({ ok: true }),
  transcriptFor: () => null, isIdle: () => false, membership: () => 'member', isCommitted: () => true,
})

test('Sidecar driver-gone 410 GC, links constraints, and non-human prompt naming suppression', async () => {
  const root = mkTmp('feather-sidecar-parity-')
  try {
    let driverAlive = true
    const killed = []
    const sidecar = createSidecarService({
      dir: path.join(root, 'sidecars'),
      spawnPeer: async () => {},
      deliveries: quietDeliveries(root),
      killPeer: (id) => killed.push(id),
      isDriverAlive: () => driverAlive,
    })
    const { group, peers } = await sidecar.createGroup({ driverSessionId: 'drv-11111111', cwd: root, peers: [{ role: 'peer1', agent: 'claude' }] })
    assert.equal(sidecar.driverForPeer(peers[0].sessionId), 'drv-11111111')
    driverAlive = false
    assert.throws(() => sidecar.postMessage({ groupId: group.id, from: 'peer1', to: 'driver', text: 'hello' }), err => err.status === 410)
    assert.deepEqual(killed, [peers[0].sessionId])

    // Prompts omit Chat title instruction for sidecar & automated chats
    assert.ok(!buildSystemPrompt({ id: '11111111-1111-4111-8111-111111111111', cwd: root, port: 4875, sidecar: { groupId: 'g', role: 'p', peers: [] } }).includes('Chat title:'))
    assert.ok(!buildSystemPrompt({ id: '11111111-1111-4111-8111-111111111111', cwd: root, port: 4875, automated: true }).includes('Chat title:'))

    // Links strict boolean + stale reorder 409 + sidecar driver front page
    const chatsState = createJsonState({ file: path.join(root, 'chats.json'), defaultValue: {}, validate: isRecord })
    const links = createLinksService({ chatsState, home: root, resolveDriverForPeer: id => id === 'peer-1' ? 'drv-1' : null })
    assert.throws(() => links.upsert('drv-1', { target: '/tmp/a.md', front: 'yes' }), err => err.status === 400)
    links.upsert('drv-1', { target: '/tmp/a.md', front: false })
    assert.throws(() => links.reorder('drv-1', ['/tmp/stale.md']), err => err.status === 409)
    const r = links.agentAction('peer-1', { action: 'add', chat: 'drv-1', target: '/tmp/dash.md', front: true })
    assert.equal(r.chat, 'drv-1')
    assert.throws(() => links.agentAction('peer-1', { action: 'add', chat: 'drv-1', target: '/tmp/x.md', front: false }), err => err.status === 403)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('SSE streams skip ended/destroyed responses and absorb async error events without crashing', async () => {
  const root = mkTmp('feather-sse-guard-')
  try {
    function fakeRes() {
      const ee = new EventEmitter()
      ee.writableEnded = false
      ee.destroyed = false
      ee.writes = []
      ee.writeHead = () => {}
      ee.write = (chunk) => {
        if (ee.writableEnded || ee.destroyed) throw new Error('ERR_STREAM_WRITE_AFTER_END')
        ee.writes.push(chunk)
        return true
      }
      return ee
    }

    const hub = createStreamHub({ resolveAdapter: () => null, resolvePath: () => null })
    const res = fakeRes()
    hub.handleSessionSse({ params: { id: 's1' }, headers: {}, query: {} }, res)
    assert.equal(res.writes.length, 1)
    // Async error event on socket must not throw uncaught
    assert.doesNotThrow(() => res.emit('error', new Error('EPIPE')))
    // Writing after ended must be a safe no-op (not call res.write)
    const res2 = fakeRes()
    hub.handleSessionSse({ params: { id: 's2' }, headers: {}, query: {} }, res2)
    res2.writableEnded = true
    assert.doesNotThrow(() => hub.broadcastSession('s2', 'message', { hello: 1 }))
    assert.equal(res2.writes.length, 1)
    res.emit('close')
    res2.emit('close')
    hub.closeAll()

    // Sidecar stream SSE has the same guard
    const sidecar = createSidecarService({
      dir: path.join(root, 'sidecars'),
      spawnPeer: async () => {}, deliveries: quietDeliveries(root), killPeer: () => {},
    })
    const { group } = await sidecar.createGroup({ driverSessionId: 'drv-22222222', cwd: root, peers: [{ role: 'p1', agent: 'claude' }] })
    const sres = fakeRes()
    sidecar.handleStream({ params: { id: group.id } }, sres)
    assert.doesNotThrow(() => sres.emit('error', new Error('ECONNRESET')))
    sres.writableEnded = true
    assert.doesNotThrow(() => sidecar.postMessage({ groupId: group.id, from: 'driver', to: 'p1', text: 'ping' }))
    sres.emit('close')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
