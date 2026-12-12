import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createStreamHub } from '../server/core/stream.js'
import { readCompleteLines } from '../server/core/transcript-lines.js'

const adapter = { parseLine: line => { const o = JSON.parse(line); return { role: 'assistant', uuid: String(o.n), content: [{ type: 'text', text: `m${o.n}` }] } } }

function tmpFile(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-catchup-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'chat.jsonl')
  fs.writeFileSync(file, body)
  return file
}

function fakeRes() {
  const res = new EventEmitter()
  res.writableEnded = false
  res.destroyed = false
  res.writes = []
  res.writeHead = () => {}
  res.write = chunk => { res.writes.push(chunk); return true }
  return res
}

const ids = res => res.writes.join('').split('\n').filter(l => l.startsWith('id: ')).map(l => Number(l.slice(4)))

test('readCompleteLines: offsets are exact across chunk borders; blank lines and a partial tail are safe', async t => {
  const big = 'x'.repeat(200 * 1024) // one record larger than three chunks
  const body = `\n\n{"n":1}\n${JSON.stringify({ n: 2, pad: big })}\n{"n":3}\n{"n":4`
  const file = tmpFile(t, body)
  const seen = []
  for await (const rec of readCompleteLines(file, 0, Buffer.byteLength(body))) seen.push(rec)
  assert.deepEqual(seen.map(r => r.line.length ? JSON.parse(r.line).n : null), [null, null, 1, 2, 3])
  assert.equal(seen.at(-1).offset, body.lastIndexOf('\n') + 1)
  for (const r of seen) assert.equal(body[r.offset - 1], '\n')
})

test('catch-up of a large transcript keeps order and lets the event loop run', async t => {
  const pad = 'y'.repeat(2000)
  const count = 5000 // about 10 MB
  let body = ''
  for (let n = 0; n < count; n++) body += JSON.stringify({ n, pad }) + '\n'
  const file = tmpFile(t, body)
  const got = []
  const hub = createStreamHub({ resolveAdapter: () => adapter, resolvePath: () => file, onMessage: (_id, msg) => got.push(Number(msg.uuid)) })
  t.after(() => hub.closeAll())
  hub.resetOffset('s1', 0)

  let turns = 0
  let stop = false
  const spin = () => { if (!stop) { turns++; setImmediate(spin) } }
  setImmediate(spin)
  const first = hub.processFile(file, 's1')
  const second = hub.processFile(file, 's1') // a change during the drain joins it; no second reader
  assert.equal(first, second)
  await first
  stop = true

  assert.equal(got.length, count)
  assert.deepEqual(got.slice(0, 3), [0, 1, 2])
  assert.ok(got.every((n, i) => n === i), 'records arrive once, in file order')
  assert.ok(turns > 50, `event loop ran only ${turns} times during the catch-up`)

  // A later append is read from the saved offset only.
  fs.appendFileSync(file, JSON.stringify({ n: count }) + '\n{"n":"partial"')
  await hub.processFile(file, 's1')
  assert.equal(got.length, count + 1)
  assert.equal(got.at(-1), count)
})

test('resetOffset during a drain restarts from the new offset', async t => {
  let body = ''
  for (let n = 0; n < 2000; n++) body += JSON.stringify({ n, pad: 'z'.repeat(500) }) + '\n'
  const file = tmpFile(t, body)
  const got = []
  let hub
  hub = createStreamHub({
    resolveAdapter: () => adapter, resolvePath: () => file,
    onMessage: (_id, msg) => { got.push(Number(msg.uuid)); if (got.length === 300) { hub.resetOffset('s1', 0); hub.processFile(file, 's1') } },
  })
  t.after(() => hub.closeAll())
  hub.resetOffset('s1', 0)
  await hub.processFile(file, 's1')
  assert.equal(got.length, 300 + 2000)
  assert.deepEqual(got.slice(300, 303), [0, 1, 2])
  assert.equal(got.at(-1), 1999)
})

test('SSE replay sends missed records in order, then the client receives live ones', async t => {
  let body = ''
  for (let n = 0; n < 1500; n++) body += JSON.stringify({ n, pad: 'w'.repeat(300) }) + '\n'
  const file = tmpFile(t, body)
  const hub = createStreamHub({ resolveAdapter: () => adapter, resolvePath: () => file })
  t.after(() => hub.closeAll())
  const res = fakeRes()
  hub.handleSessionSse({ params: { id: 's1' }, headers: { 'last-event-id': '0' }, query: {} }, res)
  assert.equal(hub.hasSessionClients('s1'), false, 'the client is not live until its replay ends')
  while (!hub.hasSessionClients('s1')) await new Promise(r => setTimeout(r, 5))
  const replayed = ids(res)
  assert.equal(replayed.length, 1500)
  assert.equal(replayed.at(-1), Buffer.byteLength(body))
  assert.ok(replayed.every((v, i) => i === 0 || v > replayed[i - 1]))

  fs.appendFileSync(file, JSON.stringify({ n: 1500 }) + '\n')
  await hub.processFile(file, 's1')
  const all = ids(res)
  assert.equal(all.filter(v => v === fs.statSync(file).size).length, 1, 'the live record arrives once')
  res.emit('close')
  assert.equal(hub.hasSessionClients('s1'), false)
})
