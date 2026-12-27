import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import http from 'node:http'
import { Readable } from 'node:stream'
import { createBriefService } from '../server/core/brief.js'
import { createIntakeService } from '../server/core/intake.js'
import { deepgramTranscribe, MAX_AUDIO_BYTES } from '../server/core/files.js'
import { COORDINATOR_CHAT_ID, createShortcutService, installPublicIntakeRoute, installShortcutIntake } from '../server/core/shortcut.js'
import { createFeatherServer } from '../server/index.js'

const SHORTCUT_KEY = 'a'.repeat(64)

// Real route, real capture service, real Deepgram client code (its network call is a fake), fake chat send.
async function rig(t, { writeKey = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-shortcut-'))
  const keyFile = path.join(root, 'shortcut-coordinator.key')
  if (writeKey) fs.writeFileSync(keyFile, SHORTCUT_KEY + '\n', { mode: 0o600 })
  const sent = []
  const deepgramCalls = []
  let transcript = 'Remind me to call the roofer tomorrow.'
  let deepgramStatus = 200
  const fetchImpl = async (url, init) => {
    deepgramCalls.push({ url, type: init.headers['Content-Type'], bytes: init.body.length })
    if (deepgramStatus !== 200) return { ok: false, status: deepgramStatus }
    return { ok: true, json: async () => ({ results: { channels: [{ alternatives: [{ transcript }] }] } }) }
  }
  const brief = createBriefService({ file: path.join(root, 'brief.json'), wikiDir: root })
  const intake = createIntakeService({ tokenFile: path.join(root, 'intake-token'), brief })
  const shortcut = createShortcutService({
    keyFile,
    transcribe: (audio, contentType) => deepgramTranscribe({ key: 'test-key', audio, contentType, fetchImpl }),
    send: async text => { sent.push(text) },
  })
  const app = express()
  installPublicIntakeRoute(app, { intake, shortcut })
  app.use(express.json({ limit: '512kb' }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const url = `http://127.0.0.1:${server.address().port}/api/public/intake`
  const post = async (key, type, body, extra = {}) => {
    const headers = { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(type ? { 'Content-Type': type } : {}) }
    const res = await fetch(url, { method: 'POST', headers, body, ...extra })
    return { status: res.status, json: await res.json() }
  }
  return { url, post, sent, deepgramCalls, brief, keyFile, captureKey: intake.ensureToken(), setTranscript: v => { transcript = v }, setDeepgramStatus: v => { deepgramStatus = v } }
}

test('missing or wrong key is rejected with 401 and nothing is sent', async t => {
  const r = await rig(t)
  for (const key of ['', 'b'.repeat(64), SHORTCUT_KEY.slice(0, 63), `${SHORTCUT_KEY}a`]) {
    const res = await post401(r, key)
    assert.equal(res.status, 401)
  }
  assert.equal((await r.post('b'.repeat(64), 'audio/x-m4a', Buffer.alloc(2048, 1))).status, 401)
  assert.deepEqual(r.sent, [])
  assert.equal(r.deepgramCalls.length, 0)
  assert.equal(r.brief.list().length, 0)
})
const post401 = (r, key) => r.post(key, 'application/json', JSON.stringify({ text: 'hello' }))

test('shortcut key sends audio through transcription into the fixed chat', async t => {
  const r = await rig(t)
  for (const type of ['audio/x-m4a', 'audio/mp4', 'application/octet-stream']) {
    const res = await r.post(SHORTCUT_KEY, type, Buffer.alloc(4096, 7))
    assert.equal(res.status, 200)
    assert.deepEqual(res.json, { ok: true, kind: 'audio', chars: 38, transcript: 'Remind me to call the roofer tomorrow.' })
  }
  assert.deepEqual(r.sent, Array(3).fill('Remind me to call the roofer tomorrow.'))
  assert.deepEqual(r.deepgramCalls.map(c => [c.type, c.bytes]), [['audio/x-m4a', 4096], ['audio/mp4', 4096], ['application/octet-stream', 4096]])
  assert.equal(r.brief.list().length, 0, 'the shortcut key never files a capture')
})

test('a long transcript returns a short snippet but sends the full text', async t => {
  const r = await rig(t)
  const long = 'word '.repeat(80).trim()
  r.setTranscript(long)
  const res = await r.post(SHORTCUT_KEY, 'audio/x-m4a', Buffer.alloc(100, 1))
  assert.equal(res.json.chars, long.length)
  assert.equal(res.json.transcript.length, 140)
  assert.deepEqual(r.sent, [long])
})

test('silent audio, empty audio and transcription failure send nothing', async t => {
  const r = await rig(t)
  r.setTranscript('')
  assert.equal((await r.post(SHORTCUT_KEY, 'audio/x-m4a', Buffer.alloc(100, 1))).status, 422)
  assert.equal((await r.post(SHORTCUT_KEY, 'audio/x-m4a', Buffer.alloc(0))).status, 400)
  r.setDeepgramStatus(401)
  const failed = await r.post(SHORTCUT_KEY, 'audio/x-m4a', Buffer.alloc(100, 1))
  assert.equal(failed.status, 502, 'a Deepgram auth failure must not look like a bad Shortcut key')
  assert.match(failed.json.error, /transcription failed/)
  assert.deepEqual(r.sent, [])
})

test('plain text fallback: JSON and text/plain both reach the fixed chat', async t => {
  const r = await rig(t)
  const a = await r.post(SHORTCUT_KEY, 'application/json', JSON.stringify({ text: '  buy milk  ' }))
  const b = await r.post(SHORTCUT_KEY, 'text/plain; charset=utf-8', 'call mom')
  assert.deepEqual([a.status, b.status], [200, 200])
  assert.deepEqual(a.json, { ok: true, kind: 'text', chars: 8, transcript: 'buy milk' })
  assert.deepEqual(r.sent, ['buy milk', 'call mom'])
  assert.equal((await r.post(SHORTCUT_KEY, 'application/json', JSON.stringify({ text: '   ' }))).status, 422)
  assert.equal(r.deepgramCalls.length, 0)
})

test('shortcut key cannot reach capture flows, and multipart is refused', async t => {
  const r = await rig(t)
  const capture = await r.post(SHORTCUT_KEY, 'application/json', JSON.stringify({ url: 'https://example.com/a', note: 'file this', bucket: 'buy', spawnChat: true }))
  assert.equal(capture.status, 422)
  const form = new FormData()
  form.append('file', new Blob([Buffer.alloc(64, 1)], { type: 'audio/x-m4a' }), 'memo.m4a')
  const res = await r.post(SHORTCUT_KEY, null, form)
  assert.equal(res.status, 415)
  assert.match(res.json.error, /Request Body = File/)
  assert.equal(r.brief.list().length, 0)
  assert.deepEqual(r.sent, [])
})

test('capture key cannot reach the fixed chat, and capture still works', async t => {
  const r = await rig(t)
  const audio = await r.post(r.captureKey, 'audio/x-m4a', Buffer.alloc(2048, 1))
  assert.equal(audio.status, 400)
  const plain = await r.post(r.captureKey, 'text/plain', 'hello coordinator')
  assert.equal(plain.status, 400)
  assert.deepEqual(r.sent, [])
  assert.equal(r.deepgramCalls.length, 0)

  const ok = await r.post(r.captureKey, 'application/json', JSON.stringify({ note: 'a thought to keep', bucket: 'read' }))
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  assert.equal(ok.json.item.bucket, 'read')
  assert.equal(r.brief.list().length, 1)
  assert.deepEqual(r.sent, [], 'a capture never types into the chat')
})

test('oversized audio gets a clean 413, with and without Content-Length, and is never transcribed', async t => {
  const r = await rig(t)
  const declared = await r.post(SHORTCUT_KEY, 'audio/x-m4a', Buffer.alloc(MAX_AUDIO_BYTES + 1, 1))
  assert.equal(declared.status, 413)
  assert.match(declared.json.error, /25 MB/)

  const chunk = Buffer.alloc(1024 * 1024, 1)
  let pulled = 0
  const stream = new Readable({ read() { pulled += 1; this.push(pulled <= 40 ? chunk : null) } })
  const before = process.memoryUsage().arrayBuffers
  const chunked = await r.post(SHORTCUT_KEY, 'audio/x-m4a', Readable.toWeb(stream), { duplex: 'half' })
  assert.equal(chunked.status, 413)
  assert.ok(process.memoryUsage().arrayBuffers - before < 2 * MAX_AUDIO_BYTES, 'the server stops buffering at the limit')

  const atLimit = await r.post(SHORTCUT_KEY, 'audio/x-m4a', Buffer.alloc(MAX_AUDIO_BYTES, 1))
  assert.equal(atLimit.status, 200)
  assert.deepEqual(r.deepgramCalls.map(c => c.bytes), [MAX_AUDIO_BYTES])
  assert.equal(r.sent.length, 1)
})

test('deleting the key file revokes the shortcut, and a new file rotates it, without a restart', async t => {
  const r = await rig(t)
  assert.equal((await r.post(SHORTCUT_KEY, 'text/plain', 'one')).status, 200)
  fs.rmSync(r.keyFile)
  assert.equal((await r.post(SHORTCUT_KEY, 'text/plain', 'two')).status, 401)
  const next = 'c'.repeat(64)
  fs.writeFileSync(r.keyFile, next + '\n', { mode: 0o600 })
  assert.equal((await r.post(SHORTCUT_KEY, 'text/plain', 'three')).status, 401)
  assert.equal((await r.post(next, 'text/plain', 'four')).status, 200)
  fs.writeFileSync(r.keyFile, 'short\n')
  assert.equal((await r.post('short', 'text/plain', 'five')).status, 401, 'a too-short key never matches')
  assert.deepEqual(r.sent, ['one', 'four'])
})

test('with no key file the route behaves exactly as plain capture', async t => {
  const r = await rig(t, { writeKey: false })
  assert.equal((await r.post(SHORTCUT_KEY, 'text/plain', 'hi')).status, 401)
  assert.equal((await r.post(r.captureKey, 'application/json', JSON.stringify({ note: 'keep', bucket: 'watch' }))).status, 200)
  assert.deepEqual(r.sent, [])
})

test('a keep-alive connection still works after an oversized chunked upload', async t => {
  const r = await rig(t)
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => agent.destroy())
  const send = (type, write) => new Promise((resolve, reject) => {
    const req = http.request(r.url, { method: 'POST', agent, headers: { Authorization: `Bearer ${SHORTCUT_KEY}`, 'Content-Type': type } }, res => {
      let body = ''
      res.on('data', d => { body += d })
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body), socket: req.socket }))
    })
    req.on('error', reject)
    write(req)
  })
  const chunk = Buffer.alloc(64 * 1024, 1)
  const big = await send('audio/x-m4a', async req => {
    for (let i = 0; i < 26 * 16; i++) if (!req.write(chunk)) await new Promise(ok => req.once('drain', ok))
    req.end()
  })
  assert.equal(big.status, 413)
  const next = await send('text/plain', req => req.end('still here'))
  assert.equal(next.status, 200)
  assert.equal(next.socket, big.socket, 'the second request reused the same connection')
  const overText = await send('text/plain', req => req.end(Buffer.alloc(70 * 1024, 97)))
  assert.equal(overText.status, 413)
  assert.equal((await send('text/plain', req => req.end('and again'))).status, 200)
  assert.deepEqual(r.sent, ['still here', 'and again'])
  assert.equal(r.deepgramCalls.length, 0)
})

test('the key is checked before any body is parsed, and bad JSON gets a plain JSON error', async t => {
  const r = await rig(t)
  const secret = '{"text": "PRIVATE-BODY-MARKER'
  const logs = []
  const original = console.error
  console.error = (...args) => { logs.push(args.join(' ')) }
  t.after(() => { console.error = original })
  const noKey = await r.post('', 'application/json', secret)
  assert.deepEqual([noKey.status, noKey.json], [401, { error: 'invalid intake token' }])
  const wrongKeyBig = await r.post('b'.repeat(64), 'application/json', JSON.stringify({ text: 'x'.repeat(600 * 1024) }))
  assert.equal(wrongKeyBig.status, 401)
  for (const key of [SHORTCUT_KEY, r.captureKey]) {
    const bad = await r.post(key, 'application/json', secret)
    assert.deepEqual([bad.status, bad.json], [400, { error: 'invalid JSON' }])
    const big = await r.post(key, 'application/json', JSON.stringify({ text: 'x'.repeat(600 * 1024) }))
    assert.equal(big.status, 413)
  }
  assert.equal((await r.post(SHORTCUT_KEY, 'application/json', '[1,2]')).status, 422)
  assert.equal((await r.post(r.captureKey, 'application/json', 'null')).status, 400)
  assert.ok(!logs.some(l => l.includes('PRIVATE-BODY-MARKER')), 'request bodies never reach the log')
  assert.deepEqual(r.sent, [])
  assert.equal(r.brief.list().length, 0)
})

test('an upload far past the limit is cut off, and the server keeps serving', async t => {
  const r = await rig(t)
  const chunk = Buffer.alloc(1024 * 1024, 1)
  let pulled = 0
  const stream = new Readable({ read() { pulled += 1; this.push(pulled <= 130 ? chunk : null) } })
  const res = await r.post(SHORTCUT_KEY, 'audio/x-m4a', Readable.toWeb(stream), { duplex: 'half' }).catch(err => ({ cut: err }))
  assert.ok(res.cut || res.status === 413, 'the client sees a 413 or a closed connection, never a 200')
  assert.ok(pulled < 130, 'the server stopped reading well before the end')
  assert.equal((await r.post(SHORTCUT_KEY, 'text/plain', 'ok')).status, 200)
  assert.equal(r.deepgramCalls.length, 0)
})

test('full server: the public route sits ahead of the JSON parser', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-shortcut-full-'))
  const stateDir = path.join(root, 'state')
  const instance = createFeatherServer({
    ...process.env, HOST: '127.0.0.1', PORT: '0', HOME: root, FEATHER_STATE_DIR: stateDir,
    FEATHER_WIKI_DIR: path.join(root, 'wiki'), FEATHER_PROJECTS_DIR: path.join(root, 'projects'), FEATHER_REAP_OWNED_ONLY: '1',
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await instance.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const url = `http://127.0.0.1:${instance.server.address().port}/api/public/intake`
  const post = async (key, body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body })
    return { status: res.status, type: res.headers.get('content-type'), text: await res.text() }
  }
  const malformed = await post('', '{"text": "oops')
  assert.equal(malformed.status, 401)
  assert.match(malformed.type, /application\/json/)
  assert.equal((await post('b'.repeat(64), JSON.stringify({ text: 'x'.repeat(600 * 1024) }))).status, 401)
  // This test must never send with a valid key: tmux is machine-wide, so a real server would type into the live chat.
})

test('production wiring sends only to the fixed Coordinator chat and reads the key from the state dir', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-shortcut-wire-'))
  fs.writeFileSync(path.join(root, 'shortcut-coordinator.key'), SHORTCUT_KEY + '\n', { mode: 0o600 })
  const calls = []
  const app = express()
  installShortcutIntake(app, {
    config: { stateDir: root, deepgramKey: '' },
    intake: { validateToken: () => false },
    chats: { sendToChat: async (id, text) => { calls.push(['send', id, text]) } },
    inbox: { clearForSession: id => { calls.push(['clear', id]) } },
  })
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const url = `http://127.0.0.1:${server.address().port}/api/public/intake`
  const headers = { Authorization: `Bearer ${SHORTCUT_KEY}`, 'Content-Type': 'application/json' }
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ text: 'hi', chatId: 'another-chat', spawnChat: true }) })
  assert.equal(res.status, 200)
  assert.equal(COORDINATOR_CHAT_ID, '6b1a91e1-22e8-436a-8d68-468ca72fce20')
  assert.deepEqual(calls, [['send', COORDINATOR_CHAT_ID, 'hi'], ['clear', COORDINATOR_CHAT_ID]])
  const audio = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'audio/x-m4a' }, body: Buffer.alloc(64, 1) })
  assert.equal(audio.status, 503, 'no Deepgram key configured means a clear 503, and nothing is sent')
  assert.equal(calls.length, 2)
})
