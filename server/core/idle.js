import fs from 'node:fs'
import { lastMessageMsFromFile } from './stream.js'

export function sameTranscript(fpath, before) {
  const after = fs.statSync(fpath, { throwIfNoEntry: false })
  return Boolean(after && after.dev === before.dev && after.ino === before.ino &&
    after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs)
}

// Disposal is destructive. Listing and Inbox still use the last visible message.
// A transcript write is independent proof of life even when the tail contains
// only media, tool results, or a partial line.
export function inspectIdle({ adapter, fpath, created, updated = 0, now, idleMs }) {
  const cutoff = now - idleMs
  if (!(idleMs > 0) || !(created > 0) || !Number.isFinite(cutoff) || !Number.isFinite(updated) ||
      created >= cutoff || updated >= cutoff) {
    return { reap: false, reason: 'session' }
  }
  if (!adapter || !fpath) return { reap: false, reason: 'unresolved' }
  try {
    const stat = fs.statSync(fpath)
    if (!stat.isFile() || !stat.size) return { reap: false, reason: 'unresolved' }
    if (stat.mtimeMs >= cutoff) return { reap: false, reason: 'write' }
    if (adapter.turnState) {
      // Silence, a capped read, and a new tmux creation time cannot prove
      // that a turn finished. Require actual evidence from the adapter.
      const state = adapter.turnState(fpath, stat.size, cutoff)
      if (state !== 'ended') return { reap: false, reason: state }
    }
    const last = lastMessageMsFromFile(fpath, adapter, 0)
    if (last >= cutoff) return { reap: false, reason: 'message' }
    if (!last && !adapter.turnState) return { reap: false, reason: 'unknown' }
    if (!sameTranscript(fpath, stat)) return { reap: false, reason: 'changed' }
    return { reap: true, reason: 'idle', stat }
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[reap] cannot verify transcript:', e.code || e.message)
    return { reap: false, reason: 'unreadable' }
  }
}
