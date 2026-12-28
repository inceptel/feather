import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const helper = fileURLToPath(new URL('./video-cache.py', import.meta.url))
const pending = new Map()
const video = /\.(mp4|mov|m4v|webm|mkv)$/i
export const isVideo = p => video.test(p)

async function retrieve(p, home) {
  const { stdout } = await run('/usr/bin/python3', ['-I', helper, p], { timeout: 240000 })
  const file = stdout.trim()
  if (path.dirname(file) !== path.join(home, '.cache/feather-playback') ||
      !/^[a-f0-9]{64}\.(mp4|mov|m4v|webm|mkv)$/.test(path.basename(file))) {
    throw new Error('Invalid playback path')
  }
  return file
}

export async function serveArchivedVideo(req, res, p, config, fetchVideo = retrieve) {
  if (!isVideo(p) || !p.startsWith(path.join(config.home, 'projects') + path.sep) ||
      !fs.existsSync(p + '.cold.txt')) return res.status(404).json({error: 'not found'})
  if (req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403)
  try {
    if (!pending.has(p)) {
      if (pending.size >= 4) return res.set('Retry-After','10').sendStatus(503)
      pending.set(p, fetchVideo(p, config.home).finally(() => pending.delete(p)))
    }
    const cached = await pending.get(p)
    if (res.destroyed) return
    res.set('Cache-Control', 'private, no-store')
    if (['1','true'].includes(req.query.download)) res.attachment(path.basename(p))
    res.sendFile(cached, {dotfiles: 'allow', cacheControl: false})
  } catch (e) {
    console.warn('[archive] video retrieval failed', e.code || e.name)
    if (!res.destroyed) res.set('Retry-After','15').status(503).json({error:'Archived video unavailable. Retry shortly.'})
  }
}

// Both personal sites share the same account cache. The helper also locks across processes.
let cleanup
export function startPlaybackCleanup(home) {
  if (cleanup || !fs.existsSync(path.join(home, '.local/bin/cold'))) return
  const clean = () => {
    if (!fs.existsSync(path.join(home, '.cache/feather-playback'))) return
    run('/usr/bin/python3', ['-I', helper, '--prune'], {timeout: 300000})
      .catch(e => console.warn('[archive] cleanup failed', e.code || e.name))
  }
  clean()
  cleanup = setInterval(clean, 3600000).unref()
}
