import fs from 'node:fs'
import path from 'node:path'

const CACHE_VERSION = 2

// Disk-persisted transcript metadata cache so cold restarts stay fast across hundreds of JSONLs.
export function createSessionFactsCache({ file, flushDelayMs = 2000 }) {
  const map = new Map()
  let dirty = false
  let timer = null

  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (raw && typeof raw === 'object' && raw.version === CACHE_VERSION && raw.entries && typeof raw.entries === 'object') {
        for (const [k, v] of Object.entries(raw.entries)) {
          if (v && typeof v === 'object' && Number.isFinite(v.size) && Number.isFinite(v.mtimeMs)) {
            map.set(k, v)
          }
        }
      }
    } catch { /* missing or corrupt cache rebuilds automatically */ }
  }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null }
    if (!dirty || !file) return
    dirty = false
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp-${process.pid}`
      const entries = Object.fromEntries(map.entries())
      fs.writeFileSync(tmp, JSON.stringify({ version: CACHE_VERSION, entries }), { mode: 0o600 })
      fs.renameSync(tmp, file)
    } catch (err) {
      console.warn(`[facts-cache] flush failed: ${err.message}`)
    }
  }

  function scheduleFlush() {
    dirty = true
    if (!file || timer) return
    timer = setTimeout(flush, flushDelayMs)
    timer.unref?.()
  }

  function get(fpath, size, mtimeMs) {
    const rec = map.get(fpath)
    return rec && rec.size === size && rec.mtimeMs === mtimeMs ? rec : null
  }

  function set(fpath, facts) {
    map.set(fpath, facts)
    scheduleFlush()
  }

  function prune(livePaths) {
    let removed = 0
    for (const k of map.keys()) {
      if (!livePaths.has(k)) { map.delete(k); removed++ }
    }
    if (removed > 0) scheduleFlush()
    return removed
  }

  return { get, set, prune, flush, size: () => map.size }
}
