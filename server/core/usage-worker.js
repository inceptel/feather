import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { allAdapters } from '../harnesses/index.js'

// Decode just the potentially relevant JSONL records. A multi-GB transcript
// can exceed V8's maximum string size even when its token records are tiny.
const markers = {
  codex: ['"token_count"', '"turn_context"', '"session_meta"'],
  claude: ['"usage"'],
  omp: ['"usage"', '"session"'],
  agy: ['PLANNER_RESPONSE'],
}
function* records(file, adapter, size) {
  const keys = markers[adapter]?.map(m => Buffer.from(m))
  const needed = line => !keys || keys.some(k => line.includes(k))
  const fd = fs.openSync(file, 'r')
  try {
    let remaining = size
    const parts = []
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    while (remaining > 0) {
      const n = fs.readSync(fd, buffer, 0, Math.min(remaining, buffer.length), null)
      if (!n) break
      remaining -= n
      const chunk = buffer.subarray(0, n)
      let start = 0
      while (start < n) {
        const end = chunk.indexOf(10, start)
        if (end < 0) {
          parts.push(Buffer.from(chunk.subarray(start)))
          break
        }
        let line = chunk.subarray(start, end)
        if (parts.length) {
          parts.push(line)
          line = Buffer.concat(parts)
          parts.length = 0
        }
        if (needed(line)) yield line.toString('utf8')
        start = end + 1
      }
    }
    const last = Buffer.concat(parts)
    if (last.length && needed(last)) yield last.toString('utf8')
  } finally { fs.closeSync(fd) }
}

const adapters = new Map(allAdapters().map(adapter => [adapter.id, adapter]))
for (const { adapter, fpath, id, size, mtimeMs } of workerData) {
  try {
    const parsed = adapters.get(adapter).parseUsage(records(fpath, adapter, size), id)
    const result = Array.isArray(parsed) ? { events: parsed, rateLimits: null } : parsed
    parentPort.postMessage({ fpath, id, size, mtimeMs, events: result.events, rateLimits: result.rateLimits, credits: result.credits || null })
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[usage] cannot read', adapter, id, error.code || error.name)
  }
}
