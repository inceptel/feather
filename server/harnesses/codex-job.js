import fs from 'node:fs'

// Recheck the latest explicit completion when the stream missed the event
// (e.g. service restart or a reply faster than terminal delivery confirmation).
// Never parse a nested tool result as a lifecycle event, or infer success from
// an idle/closed terminal. Do not replay old messages to inbox or autopilot.
export function completedCodexJob(file, startedAt) {
  const since = Date.parse(startedAt)
  if (!file || !Number.isFinite(since)) return false
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const {size} = fs.fstatSync(fd)
    const length = Math.min(size, 512 * 1024)
    if (!length) return false
    const buf = Buffer.allocUnsafe(length)
    if (fs.readSync(fd, buf, 0, length, size-length) !== length) return false
    const lines = buf.toString('utf8').split('\n')
    // Exclude the incomplete last line and a possible partial first line.
    for (let n = lines.length - 2; n >= (size > length ? 1 : 0); n--) {
      const row = lines[n]
      if (!row.includes('task_complete')) continue
      let record
      try { record = JSON.parse(row) } catch { continue }
      const p = record?.payload
      if (record?.type !== 'event_msg' || p?.type !== 'task_complete') continue
      const ended = Date.parse(record.timestamp)
      return Number.isFinite(p.started_at) && p.started_at >= Math.floor(since/1000) &&
        p.started_at <= ended/1000 && ended >= since
    }
    return false
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[codex] checking scheduled completion:', e.message)
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
