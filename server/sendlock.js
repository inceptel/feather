// Per-key async FIFO mutex so concurrent sends to one chat never interleave.
export function createKeyedLock() {
  const tails = new Map()
  function withLock(key, fn) {
    const prev = tails.get(key) || Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    const tracked = run.then(() => {}, () => {}).finally(() => { if (tails.get(key) === tracked) tails.delete(key) })
    tails.set(key, tracked)
    return run
  }
  withLock.busy = key => tails.has(key)
  return withLock
}
