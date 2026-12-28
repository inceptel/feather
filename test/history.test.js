import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createStreamHub, readLatestMessages } from '../server/core/stream.js'
import codex from '../server/harnesses/codex.js'

const MiB = 1024 * 1024
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-pages-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'history.jsonl')
}
const record = payload => JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T10:00:00Z', payload }) + '\n'
const text = (id, value) => record({ type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text: value }] })
const call = id => record({ type: 'function_call', call_id: id, name: 'exec', arguments: '{}' })
const output = (id, n) => record({ type: 'function_call_output', call_id: id,
  output: JSON.stringify({ output: 'preview-Ω-' + 'x'.repeat(n), metadata: { exit_code: 3 } }) })
const compact = { compact: true }

test('compact pages preserve text, outcome and exact output across large rows and new arrivals', t => {
  const file = fixture(t)
  const head = '\n' + text('a', 'one') + call('pair')
  const result = output('pair', 3 * MiB)
  const visible = '你好🌎'.repeat(2048)
  const last = text('b', visible)
  const done = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n'
  fs.writeFileSync(file, head + result + '\n' + last + done + '{"partial":')
  const page = readLatestMessages(file, codex, 2, 0, compact)
  assert.deepEqual(page.messages.map(m => m.uuid), ['pair', 'b'])
  assert.equal(page.cursor, Buffer.byteLength(head + result + '\n' + last + done))
  assert.equal(page.olderCursor, Buffer.byteLength(head))
  assert.ok(page.hasMore)
  assert.equal(page.working, false)
  assert.equal(page.messages[1].content[0].text, visible)
  const block = page.messages[0].content[0]
  assert.equal(block.tool_use_id, 'pair')
  assert.equal(block.is_error, true)
  assert.equal(block.content, undefined)
  assert.equal(block.deferredCursor, Buffer.byteLength(head + result))
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 30_000)
  fs.appendFileSync(file, 'true}\n' + text('c', 'new arrival'))
  const older = readLatestMessages(file, codex, 2, 0, { ...compact, end: page.olderCursor })
  assert.deepEqual(older.messages.map(m => m.uuid), ['a', 'pair'])
  assert.equal(older.hasMore, false)
  const rawPage = readLatestMessages(file, codex, 1, 0, { end: block.deferredCursor })
  assert.equal(rawPage.messages[0].content[0].content, 'preview-Ω-' + 'x'.repeat(3 * MiB))
  assert.deepEqual(rawPage.messages, readLatestMessages(file, codex, 1, 2).messages)
  assert.equal(readLatestMessages(file, codex, 1).messages[0].uuid, 'c')
})

test('backwards pagination round trips UTF-8 bytes at chunk and newline boundaries', t => {
  const file = fixture(t)
  for (const shift of [-2, -1, 0, 1, 2]) {
    const lead = text('a', 'β')
    const row = text('b', '🛠' + 'z'.repeat(MiB - Buffer.byteLength(text('b', '🛠')) + shift))
    fs.writeFileSync(file, lead + row)
    const page = readLatestMessages(file, codex, 1, 0, compact)
    assert.equal(page.olderCursor, Buffer.byteLength(lead))
    assert.ok(page.messages[0].content[0].text === JSON.parse(row).payload.content[0].text)
    assert.equal(readLatestMessages(file, codex, 1, 0, { end: page.olderCursor }).messages[0].uuid, 'a')
    assert.deepEqual(readLatestMessages(file, codex, 10).messages.map(m => m.uuid), ['a', 'b'])
  }
})

test('stale or mid-record page positions are rejected, including after truncation', t => {
  const file = fixture(t)
  fs.writeFileSync(file, text('a', 'hello') + '{"partial"')
  const page = readLatestMessages(file, codex, 10, 0, compact)
  assert.equal(page.cursor, Buffer.byteLength(text('a', 'hello')))
  for (const end of [NaN, -1, 0.1, Infinity, page.cursor - 1, page.cursor + 1, 99999]) {
    assert.throws(() => readLatestMessages(file, codex, 1, 0, { end }), { status: 409 })
  }
  fs.truncateSync(file)
  assert.throws(() => readLatestMessages(file, codex, 1, 0, { end: page.cursor }), { status: 409 })
  assert.deepEqual(readLatestMessages(file, codex, 10, 0, compact).messages, [])
})

function streamFixture(t, file) {
  const hub = createStreamHub({ resolveAdapter: () => codex, resolvePath: () => file })
  t.after(() => hub.closeAll())
  function open(query) {
    const res = new EventEmitter()
    let chunks = ''
    res.writeHead = () => {}
    res.write = data => { chunks += data; return true }
    const joined = hub.handleSessionSse({ params: { id: 's1' }, query, headers: {} }, res)
    t.after(() => res.emit('close'))
    return Object.assign(() => chunks, { joined })
  }
  return { open, append(line) { fs.appendFileSync(file, line); return hub.processFile(file, 's1') } }
}

test('live, replay and snapshot agree on compact tool references while other clients keep raw output', async t => {
  const file = fixture(t)
  fs.writeFileSync(file, call('job'))
  const cursor = fs.statSync(file).size
  const { open, append } = streamFixture(t, file)
  const lean = open({ view: 'chat' })
  const raw = open({})
  await append(output('job', MiB))
  const end = fs.statSync(file).size
  await append(text('reply', 'Finished ✓'))
  const replay = open({ view: 'chat', lastEventId: String(cursor) })
  await replay.joined
  const block = readLatestMessages(file, codex, 2, 0, compact).messages[0].content[0]
  assert.equal(block.deferredCursor, end)
  for (const read of [lean, replay]) {
    assert.ok(read().length < 2000)
    assert.ok(read().includes(JSON.stringify(block)))
    assert.match(read(), /Finished ✓/)
    assert.ok(read().includes('id: ' + end + '\n'))
  }
  assert.ok(raw().length > MiB)
  assert.match(raw(), /preview-Ω-/)
  assert.doesNotMatch(raw(), /deferredCursor/)
})

test('a very large or truncated gap asks Chat for a fresh page and keeps future events flowing', async t => {
  const file = fixture(t)
  fs.writeFileSync(file, output('media', 9 * MiB))
  const { open, append } = streamFixture(t, file)
  const huge = open({ view: 'chat', lastEventId: '0' })
  const stale = open({ view: 'chat', lastEventId: String(20 * MiB) })
  await Promise.all([huge.joined, stale.joined])
  await append(text('fresh', 'Following reply'))
  for (const read of [huge, stale]) {
    assert.match(read(), /event: resync/)
    assert.match(read(), /Following reply/)
    assert.ok(read().length < 1024)
  }
})

test('a missing transcript after a send is retryable on reload, and a new chat may be empty', async t => {
  const { createFeatherServer } = await import('../server/index.js')
  const { randomUUID } = await import('node:crypto')
  const home = path.dirname(fixture(t))
  const state = path.join(home, 'state')
  fs.mkdirSync(state)
  const seen = randomUUID(), fresh = randomUUID()
  const chat = { agent: 'codex', cwd: home }
  fs.writeFileSync(path.join(state, 'chats.json'), JSON.stringify({ [seen]: chat, [fresh]: chat }))
  fs.writeFileSync(path.join(state, 'receipts.json'), JSON.stringify({ [seen]: { sent: { at: Date.now() } } }))
  const app = createFeatherServer({ HOME: home, FEATHER_STATE_DIR: state, FEATHER_READ_ONLY: '1', FEATHER_LLM_GATEWAYS: '[]' })
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const get = (id, suffix = '?view=chat') => fetch('http://127.0.0.1:' + app.server.address().port + '/api/sessions/' + id + '/messages' + suffix)
  assert.equal((await get(seen)).status, 503)
  assert.equal((await get(seen, '')).status, 200)
  const empty = await get(fresh)
  assert.equal(empty.status, 200)
  assert.deepEqual((await empty.json()).messages, [])
  const dir = path.join(home, '.codex', 'sessions')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'rollout-demo-' + seen + '.jsonl'), text('restored', 'Here again'))
  const recovered = await get(seen)
  assert.equal(recovered.headers.get('cache-control'), 'no-store')
  assert.equal((await recovered.json()).messages[0].uuid, 'restored')
})

test('context snapshots are skipped before JSON decoding, even across a header split', t => {
  const file = fixture(t)
  const before = text('a', 'Before')
  const after = text('b', 'After')
  const envelope = '{"timestamp":"2026-12-13T02:48:27.876Z","ordinal":2210,"type":"compacted","payload":"'
  const spy = { ...codex, parseLine(line) {
    assert.equal(line.startsWith(envelope), false)
    return codex.parseLine(line)
  } }
  for (const shift of [-1, 0, 1, 50, 160]) {
    const n = 3 * MiB - after.length - envelope.length - 3 + shift
    const snapshot = envelope + 'x'.repeat(n) + '"}\n'
    fs.writeFileSync(file, before + snapshot + after)
    const page = readLatestMessages(file, spy, 1, 0, compact)
    assert.equal(page.olderCursor, before.length + snapshot.length)
    assert.ok(page.hasMore)
    assert.equal(page.messages[0].uuid, 'b')
    assert.deepEqual(readLatestMessages(file, spy, 2).messages.map(m => m.uuid), ['a','b'])
  }
  const ordinary = text('c', envelope + 'x'.repeat(MiB))
  fs.writeFileSync(file, ordinary)
  assert.equal(readLatestMessages(file, spy, 1).messages[0].uuid, 'c')
})

test('search indexes both sides of a snapshot, wide messages and later-completed records', async t => {
  const { createSearchIndex } = await import('../server/core/search.js')
  const index = createSearchIndex({ dbPath: ':memory:' })
  t.after(() => index.close())
  const file = fixture(t)
  const sync = async () => index.sync([{ id: 'fixture', agent:'codex', fpath: file, ...fs.statSync(file) }])
  const first = text('one', 'firstberry')
  const snapshot = JSON.stringify({ type: 'compacted', payload: 'n'.repeat(9 * MiB) }) + '\n'
  const wide = text('two', 'secondberry ' + 'ä'.repeat(3 * MiB))
  const third = text('three', 'thirdberry')
  fs.writeFileSync(file, first + snapshot + wide + third.slice(0, -3))
  await sync()
  assert.equal(index.search('firstberry').get('fixture')?.messageId, 'one')
  assert.equal(index.search('secondberry').get('fixture')?.messageId, 'two')
  assert.equal(index.search('thirdberry').size, 0)
  fs.appendFileSync(file, third.slice(-3))
  await sync()
  assert.equal(index.search('thirdberry').get('fixture')?.messageId, 'three')
})

test('readLatestMessages exposes workingSince and latest tool intent while a chat is working', t => {
  const fpath = fixture(t)
  const startIso = '2026-12-16T02:00:00.000Z'
  const lines = [
    JSON.stringify({ role: 'user', timestamp: startIso, content: [{ type: 'text', text: 'check HOA dues' }] }),
    JSON.stringify({ role: 'assistant', timestamp: '2026-12-16T02:00:05.000Z', content: [{ type: 'tool_use', name: 'read_file', intent: 'Reading HOA email' }] }),
  ]
  fs.writeFileSync(fpath, `${lines.join('\n')}\n`)
  const adapter = { parseLine: (l) => JSON.parse(l) }
  const snap = readLatestMessages(fpath, adapter, 10, 0)
  assert.equal(snap.working, true)
  assert.equal(snap.activeToolIntent, 'Reading HOA email')
  assert.equal(snap.workingSince, Date.parse(startIso))
})
