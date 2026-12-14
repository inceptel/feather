import { Worker } from 'node:worker_threads'
import { allAdapters } from '../harnesses/index.js'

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
    const cutoff = Date.now() - 8 * 86_400_000
    const meta = chatsState.read()
    const seen = new Set()
    const jobs = []
    for (const adapter of allAdapters()) {
      for (const { id, fpath, size, mtimeMs } of adapter.discoverOnDisk(meta, config)) {
        if (mtimeMs < cutoff || seen.has(fpath)) continue
        seen.add(fpath)
        const rec = cache.get(fpath)
        if (rec && rec.id === id && rec.size === size && rec.mtimeMs === mtimeMs) continue
        cache.delete(fpath)
        jobs.push({ adapter: adapter.id, id, fpath, size, mtimeMs })
      }
    }
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key)
    await readChanges(jobs, record => cache.set(record.fpath, record))
    let codexRateLimits = null
    const events = []
    for (const rec of cache.values()) {
      for (const ev of rec.events) if (ev.at >= cutoff) events.push(ev)
      if (rec.rateLimits && (!codexRateLimits || rec.rateLimits.at > codexRateLimits.at)) codexRateLimits = rec.rateLimits
    }
    return { events, codexRateLimits, files: cache.size, incomplete: seen.size - cache.size }
  }
  return () => (inFlight ??= scan().finally(() => { inFlight = undefined }))
}
