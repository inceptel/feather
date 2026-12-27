import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createJsonState, isRecord } from '../server/state.js'
import { createChatSender } from '../server/core/chat-send.js'
import { runFeatherCli } from '../bin/feather-cli'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ID = '11111111-1111-4111-8111-111111111111'

// What GET /api/sidecar/:id returns: one untracked old post, then tracked ones.
const GROUP = {
  group: { id: 'g1', status: 'active', members: [] },
  thread: [
    { seq: 1, from: 'driver', to: 'all', text: 'old post' },
    { seq: 2, from: 'driver', to: 'p1', text: 'arrived', delivery: [{ to: 'p1', status: 'delivered' }] },
    { seq: 3, from: 'p1', to: 'driver', text: 'queued', delivery: [{ to: 'driver', status: 'waiting' }] },
    { seq: 4, from: 'driver', to: 'p2', text: 'lost', delivery: [{ to: 'p2', status: 'failed' }] },
    { seq: 5, from: 'driver', to: 'all', text: 'mixed', delivery: [{ to: 'p1', status: 'delivered' }, { to: 'p2', status: 'failed' }] },
  ],
  openings: [{ to: 'p1', status: 'delivered' }, { to: 'p2', status: 'failed' }],
}

test('feather-cli sidecar read shows delivered, waiting and failed', async () => {
  let buf = ''
  const fetchImpl = async () => new Response(JSON.stringify(GROUP), { status: 200 })
  const env = { FEATHER_URL: 'http://127.0.0.1:4875', FEATHER_SESSION_ID: ID, FEATHER_BRIDGE_TOKEN: 'tok' }
  const code = await runFeatherCli(['sidecar', 'read', '--group', 'g1'], { env, fetchImpl, stdout: { write: s => { buf += s } }, stderr: { write: () => {} } })
  assert.equal(code, 0)
  assert.deepEqual(buf.trim().split('\n'), [
    '#1 [driver → all] old post',
    '#2 [driver → p1 · delivered] arrived',
    '#3 [p1 → driver · waiting] queued',
    '#4 [driver → p2 · failed] lost',
    '#5 [driver → all · p1 delivered, p2 failed] mixed',
    'opening prompt → p2: failed',
  ])
})

test('sidecar read (shell CLI) shows delivered, waiting and failed', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-sidecar-cli-'))
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(req.url === '/api/sidecar/g1' ? GROUP : { error: 'not found' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  // The CLI reads its identity from the tmux session name.
  fs.writeFileSync(path.join(root, 'tmux'), '#!/bin/sh\necho feather-11111111\n', { mode: 0o755 })
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, FEATHER_URL: `http://127.0.0.1:${server.address().port}` }
  const { stdout } = await promisify(execFile)(path.join(appDir, 'bin', 'sidecar'), ['read', '--group', 'g1', '--since', '1'], { env })
  assert.deepEqual(stdout.trim().split('\n'), [
    '[2] driver → p1 · delivered: arrived',
    '[3] p1 → driver · waiting: queued',
    '[4] driver → p2 · failed: lost',
    '[5] driver → all · p1 delivered, p2 failed: mixed',
    'opening prompt → p2: failed',
  ])
})

function sender(t, { active = true, ready = true, adapter = undefined, settled = true, onPaste = () => {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-send-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const state = (name) => createJsonState({ file: path.join(root, name), defaultValue: {}, validate: isRecord })
  const s = { pastes: [], resumed: 0 }
  Object.assign(s, createChatSender({
    config: {}, chatsState: state('chats.json'), receiptsState: state('receipts.json'), readyPromises: new Map(),
    resolveAdapter: () => adapter === undefined ? { waitUntilReady: async () => ready } : adapter,
    resumeChatProcess: () => { s.resumed++ },
    watchWhenReady: () => true,
    tmuxIsActiveImpl: () => active,
    deliverToTmuxImpl: async (id, text) => { await onPaste(text); s.pastes.push(text); return { observed: true } },
    waitForPaneSettledImpl: async () => settled,
  }))
  return s
}

test('beforeSend makes its check under the send lock, once, and can stop the paste', async (t) => {
  const order = []
  const s = sender(t, { onPaste: async (text) => { order.push(`paste ${text} starts`); await new Promise(r => setTimeout(r, 20)); order.push(`paste ${text} ends`) } })
  const first = s.sendToChat(ID, 'one')
  const second = s.sendToChat(ID, 'two', { beforeSend: async () => { order.push('check for two'); return true } })
  const third = s.sendToChat(ID, 'three', { beforeSend: async () => { order.push('check for three'); return false } })
  // A check that itself sends to another chat must not block: the lock is per chat.
  const other = s.sendToChat('22222222-2222-4222-8222-222222222222', 'elsewhere')
  assert.deepEqual((await Promise.all([first, second, third, other])).map(x => x.ok), [true, true, false, true])
  assert.deepEqual(order.filter(o => !o.includes('elsewhere')), [
    'paste one starts', 'paste one ends', 'check for two', 'paste two starts', 'paste two ends', 'check for three',
  ])
  assert.deepEqual(s.pastes.filter(p => p !== 'elsewhere'), ['one', 'two'])
})

test('a resumed chat that does not finish starting gets no paste and no last check', async (t) => {
  const s = sender(t, { active: false, ready: false })
  let checked = 0
  await assert.rejects(() => s.sendToChat(ID, 'hello', { beforeSend: () => { checked++; return true } }), err => err.status === 503)
  assert.deepEqual([s.resumed, checked, s.pastes.length], [1, 0, 0])
  // The lock is free again after the failure.
  const dormant = await s.sendToChat(ID, 'hello', { resume: false })
  assert.deepEqual(dormant, { ok: false, cancelled: true, dormant: true })
})

test('a resumed Claude or Codex chat whose screen never settles gets no paste', async (t) => {
  const s = sender(t, { active: false, adapter: {}, settled: false })
  await assert.rejects(() => s.sendToChat(ID, 'hello'), err => err.status === 503)
  assert.deepEqual([s.resumed, s.pastes.length], [1, 0])
  const ok = sender(t, { active: false, adapter: {}, settled: true })
  assert.equal((await ok.sendToChat(ID, 'hello')).ok, true)
})

test('resume can be a last-moment question: a sleeping chat that is no longer wanted stays asleep', async (t) => {
  const s = sender(t, { active: false })
  assert.deepEqual(await s.sendToChat(ID, 'hello', { resume: () => false }), { ok: false, cancelled: true, dormant: true })
  assert.deepEqual([s.resumed, s.pastes.length], [0, 0])
  assert.equal((await s.sendToChat(ID, 'hello', { resume: () => true })).ok, true)
  assert.equal(s.resumed, 1)
})
