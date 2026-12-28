import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { allAdapters } from '../harnesses/index.js'
import { estimateUsd, providerOf } from './usage-pricing.js'

export const RECENT_MS = 8 * 86_400_000   // individual requests, for rolling windows
export const HISTORY_MS = 62 * 86_400_000 // hourly totals, enough for all of last month

// Claude Code writes each helper agent's requests to its own file beside the chat.
function claudeHelperFiles(config) {
  const out = []
  const root = config.harness.claudeProjectsDir
  let dirs = []
  try { dirs = fs.readdirSync(root) } catch { return out }
  for (const dir of dirs) {
    if (/-home-user-(?:auto|autoweb)-|feather-aw|-feather-room-runs-/.test(dir)) continue
    let chats = []
    try { chats = fs.readdirSync(path.join(root, dir), { withFileTypes: true }) } catch { continue }
    for (const chat of chats) {
      if (!chat.isDirectory()) continue
      const sub = path.join(root, dir, chat.name, 'subagents')
      let files = []
      try { files = fs.readdirSync(sub) } catch { continue }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue
        try {
          const stat = fs.statSync(path.join(sub, f))
          if (stat.size >= 50) out.push({ id: chat.name, fpath: path.join(sub, f), size: stat.size, mtimeMs: stat.mtimeMs })
        } catch {}
      }
    }
  }
  return out
}

// Hourly totals keep months of history small. Hours are UTC, so day boundaries
// are exact for whole-hour time zones.
function hourly(events, since) {
  const map = new Map()
  for (const ev of events) {
    if (ev.at < since) continue
    const hour = Math.floor(ev.at / 3_600_000)
    const key = `${hour}|${ev.harness}|${ev.model}|${ev.sessionId}`
    let b = map.get(key)
    if (!b) {
      b = { hour, harness: ev.harness, model: ev.model, sessionId: ev.sessionId, provider: providerOf(ev),
        requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 }
      map.set(key, b)
    }
    b.requests++
    b.input += ev.input; b.output += ev.output; b.cacheRead += ev.cacheRead; b.cacheWrite += ev.cacheWrite
    const usd = estimateUsd(ev)
    if (usd === null) b.unpriced++
    else b.cost += usd
  }
  return [...map.values()]
}

export function readChanges(jobs, receive) {
  if (!jobs.length) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./usage-worker.js', import.meta.url), {
      workerData: jobs, execArgv: [], env: {},
    })
    worker.on('message', receive)
    worker.once('error', reject)
    worker.once('exit', code => code === 0 ? resolve() : reject(new Error('Usage reader stopped with code ' + code)))
  })
}

// One shared read while Costs is open. No worker survives a completed request.
export function makeUsageReader(config, chatsState) {
  const cache = new Map()
  let inFlight
  async function scan() {
    const cutoff = Date.now() - RECENT_MS
    const oldest = Date.now() - HISTORY_MS
    const meta = chatsState.read()
    const seen = new Set()
    const jobs = []
    for (const adapter of allAdapters()) {
      const found = adapter.discoverOnDisk(meta, config)
      if (adapter.id === 'claude') found.push(...claudeHelperFiles(config))
      for (const { id, fpath, size, mtimeMs } of found) {
        if (mtimeMs < oldest || seen.has(fpath)) continue
        seen.add(fpath)
        const rec = cache.get(fpath)
        if (rec && rec.id === id && rec.size === size && rec.mtimeMs === mtimeMs) continue
        cache.delete(fpath)
        jobs.push({ adapter: adapter.id, id, fpath, size, mtimeMs })
      }
    }
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key)
    await readChanges(jobs, record => {
      record.buckets = hourly(record.events, oldest)
      record.events = record.events.filter(ev => ev.at >= cutoff)
      cache.set(record.fpath, record)
    })
    let codexRateLimits = null
    const events = [], buckets = [], credits = []
    for (const rec of cache.values()) {
      for (const ev of rec.events) if (ev.at >= cutoff) events.push(ev)
      for (const b of rec.buckets) buckets.push(b)
      if (rec.credits) for (const c of rec.credits) credits.push(c)
      if (rec.rateLimits && (!codexRateLimits || rec.rateLimits.at > codexRateLimits.at)) codexRateLimits = rec.rateLimits
    }
    credits.sort((a, b) => a[0] - b[0])
    return { events, buckets, credits, codexRateLimits, files: cache.size, incomplete: seen.size - cache.size }
  }
  return () => (inFlight ??= scan().finally(() => { inFlight = undefined }))
}
