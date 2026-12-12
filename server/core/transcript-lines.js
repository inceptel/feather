import fs from 'node:fs'

const CHUNK_BYTES = 64 * 1024
const YIELD_EVERY = 100

const tick = () => new Promise(resolve => setImmediate(resolve))

// Yield each complete line in [start, end) with the byte offset just after it.
// It reads small chunks and gives the event loop a turn between them, so a
// large catch-up cannot stall HTTP requests or SSE heartbeats.
// A trailing fragment without a newline is not yielded.
export async function* readCompleteLines(fpath, start, end) {
  if (end <= start) return
  const stream = fs.createReadStream(fpath, { start, end: end - 1, highWaterMark: CHUNK_BYTES })
  let fragments = []
  let position = start
  let records = 0
  try {
    for await (const chunk of stream) {
      let from = 0
      while (from < chunk.length) {
        const nl = chunk.indexOf(10, from)
        if (nl < 0) { fragments.push(chunk.subarray(from)); break }
        const part = chunk.subarray(from, nl)
        const bytes = fragments.length ? Buffer.concat([...fragments, part]) : part
        fragments = []
        from = nl + 1
        yield { line: bytes.toString('utf8'), offset: position + nl + 1 }
        if (++records % YIELD_EVERY === 0) await tick()
      }
      position += chunk.length
      await tick()
    }
  } finally { stream.destroy() }
}

// Wait until a slow client has taken what we wrote, or has gone away.
export function drained(res) {
  if (!res.writableNeedDrain || res.destroyed) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { res.off('drain', done); res.off('close', done); resolve() }
    res.once('drain', done)
    res.once('close', done)
  })
}
