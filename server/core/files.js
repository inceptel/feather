import { serveArchivedVideo, isVideo, startPlaybackCleanup } from './archive-video.js'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { httpError } from '../config.js'

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024

function expandTilde(p, home) {
  if (p === '~') return home
  return typeof p === 'string' && p.startsWith('~/') ? path.join(home, p.slice(2)) : p
}

// Reads a request body up to maxBytes. With drain, an oversized body is read to its end and
// discarded (never buffered) before the 413 is thrown: answering mid-upload breaks keep-alive
// connections. A body past DRAIN_FACTOR x the limit is cut off instead (err.closeConnection).
const DRAIN_FACTOR = 4
export async function readBounded(req, maxBytes, message, { drain = false } = {}) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total <= maxBytes) { chunks.push(chunk); continue }
    if (!drain) throw httpError(413, message)
    chunks.length = 0
    if (total > maxBytes * DRAIN_FACTOR) throw Object.assign(httpError(413, message), { closeConnection: true })
  }
  if (total > maxBytes) throw httpError(413, message)
  return Buffer.concat(chunks)
}

async function streamToFileAndHash(readable, destPath) {
  const hash = createHash('sha256')
  const out = fs.createWriteStream(destPath, { mode: 0o600 })
  let bytes = 0
  let writeErr = null
  const onErr = err => { writeErr = err }
  out.on('error', onErr)
  try {
    for await (const chunk of readable) {
      if (writeErr) throw writeErr
      bytes += chunk.length
      hash.update(chunk)
      if (!out.write(chunk)) {
        await new Promise((resolve, reject) => {
          const done = () => { out.off('error', fail); resolve() }
          const fail = err => { out.off('drain', done); reject(err) }
          out.once('drain', done)
          out.once('error', fail)
        })
      }
    }
    if (writeErr) throw writeErr
    await new Promise((resolve, reject) => {
      const done = () => { out.off('error', fail); resolve() }
      const fail = err => { out.off('finish', done); reject(err) }
      out.once('finish', done)
      out.once('error', fail)
      out.end()
    })
    return { sha256: hash.digest('hex'), bytes }
  } catch (err) {
    out.destroy()
    try { fs.unlinkSync(destPath) } catch {}
    throw err
  } finally {
    out.off('error', onErr)
  }
}

async function hashFile(fpath) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(fpath)) hash.update(chunk)
  return hash.digest('hex')
}

// Deepgram speech-to-text for one bounded audio buffer; returns the transcript ('' when no speech).
export async function deepgramTranscribe({ key, audio, contentType, fetchImpl = globalThis.fetch }) {
  if (!key) throw httpError(503, 'FEATHER_DEEPGRAM_API_KEY not configured')
  const dg = await fetchImpl('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true', {
    method: 'POST',
    headers: { Authorization: `Token ${key}`, 'Content-Type': contentType || 'audio/webm' },
    body: audio,
    signal: AbortSignal.timeout(120_000),
  })
  if (!dg.ok) throw httpError(dg.status >= 400 && dg.status < 600 ? dg.status : 502, `Deepgram HTTP ${dg.status}`)
  const data = await dg.json()
  return data?.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || ''
}

export function installFileRoutes(app, { config, fetchImpl = globalThis.fetch }) {
  startPlaybackCleanup(config.home)
  fs.mkdirSync(config.uploadsDir, { recursive: true, mode: 0o700 })

  // List directory entries
  app.get('/api/files', (req, res) => {
    const raw = typeof req.query.dir === 'string' ? expandTilde(req.query.dir, config.home) : config.projectsDir
    const showHidden = req.query.hidden === '1' || req.query.hidden === 'true'
    if (!raw || !raw.startsWith('/') || raw.includes('\0')) return res.status(400).json({ error: 'invalid dir' })
    const dir = path.resolve(raw)
    try {
      const ents = fs.readdirSync(dir, { withFileTypes: true })
      const entries = ents
        .filter(e => showHidden || !e.name.startsWith('.'))
        .map(e => {
          const full = path.join(dir, e.name)
          let stat = null
          try { stat = fs.statSync(full) } catch {}
          return {
            name: e.name,
            path: full,
            type: e.isDirectory() ? 'dir' : 'file',
            size: stat?.size || 0,
            mtime: stat?.mtimeMs || 0,
          }
        })
      res.json({ dir, parent: path.dirname(dir), entries })
    } catch (err) {
      res.status(err.code === 'ENOENT' ? 404 : 500).json({ error: err.message })
    }
  })

  // Read any local file (with sandbox CSP on HTML/SVG + optional ?download=1)
  app.get('/api/file', (req, res) => {
    const raw = typeof req.query.path === 'string' ? expandTilde(req.query.path.replace(/:\d+(?::\d+)?$/, ''), config.home) : null
    if (!raw || !raw.startsWith('/') || raw.includes('\0')) return res.status(400).json({ error: 'invalid path' })
    const fpath = path.resolve(raw)
    if (!fs.existsSync(fpath)) return serveArchivedVideo(req, res, fpath, config)
    try {
      const stat = fs.statSync(fpath)
      if (stat.isDirectory()) return res.status(400).json({ error: 'path is a directory' })
      const ext = path.extname(fpath).toLowerCase()
      if (ext === '.html' || ext === '.htm' || ext === '.svg') {
        res.setHeader('Content-Security-Policy', 'sandbox;')
      }
      if (req.query.download === '1' || req.query.download === 'true') {
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(fpath).replace(/["\\\r\n]/g, '_')}"`)
      }
      res.sendFile(fpath, { dotfiles: 'allow' })
    } catch (err) { res.status(500).json({ error: err.message }) }
  })

  // Delete a workspace file or directory
  app.delete('/api/file', (req, res) => {
    const raw = typeof req.query.path === 'string' ? expandTilde(req.query.path, config.home) : null
    if (!raw || !raw.startsWith('/') || raw.includes('\0')) return res.status(400).json({ error: 'invalid path' })
    const fpath = path.resolve(raw)
    const home = path.resolve(config.home)
    if (fpath === '/' || fpath === home || fpath === path.resolve(config.stateDir)) {
      return res.status(403).json({ error: 'refusing to delete protected directory' })
    }
    if (!fs.existsSync(fpath)) return res.status(404).json({ error: 'not found' })
    try {
      fs.rmSync(fpath, { recursive: true, force: true })
      res.json({ ok: true, deleted: fpath })
    } catch (err) { res.status(500).json({ error: err.message }) }
  })

  // Serve live HTML pages with relative assets (e.g. /api/page/home/user/projects/x/front.html)
  app.get('/api/page/{*filepath}', (req, res) => {
    const parts = Array.isArray(req.params.filepath) ? req.params.filepath : [req.params.filepath]
    const raw = '/' + parts.join('/')
    if (raw.includes('\0')) return res.status(400).json({ error: 'invalid path' })
    let fpath = path.resolve(raw)
    if (!fs.existsSync(fpath)) return serveArchivedVideo(req, res, fpath, config)
    try {
      let stat = fs.statSync(fpath)
      if (stat.isDirectory()) {
        if (!req.path.endsWith('/')) {
          const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''
          return res.redirect(301, `${req.path}/${qs}`)
        }
        const idx = path.join(fpath, 'index.html')
        if (!fs.existsSync(idx)) return res.status(404).json({ error: 'no index.html in directory' })
        fpath = idx
        stat = fs.statSync(fpath)
      }
      if (!isVideo(fpath) && stat.size > 100 * 1024 * 1024) return res.status(413).send('file too large')
      res.setHeader('Cache-Control', 'no-store')
      res.sendFile(fpath, { dotfiles: 'allow' })
    } catch (err) { res.status(500).json({ error: err.message }) }
  })

  // Idempotent file/image/video upload (streamed straight to disk, no size cap)
  app.post('/api/upload', async (req, res) => {
    let tmp = null
    try {
      const filename = decodeURIComponent(String(req.headers['x-filename'] || 'upload'))
      const safe = filename.replace(/[^a-zA-Z0-9._\- ]/g, '').slice(0, 100) || 'upload'
      const reqId = String(req.headers['x-upload-id'] || '')
      if (reqId && !/^[a-zA-Z0-9_-]{8,80}$/.test(reqId)) return res.status(400).json({ error: 'invalid upload id' })
      const uploadId = reqId || randomUUID()
      const dest = `${uploadId}-${safe}`
      const fpath = path.join(config.uploadsDir, dest)
      tmp = path.join(config.uploadsDir, `.${uploadId}-${randomUUID().slice(0, 8)}.tmp`)
      const { sha256 } = await streamToFileAndHash(req, tmp)
      if (fs.existsSync(fpath)) {
        const existingHash = await hashFile(fpath)
        try { fs.unlinkSync(tmp) } catch {}
        tmp = null
        if (existingHash !== sha256) return res.status(409).json({ error: 'upload id conflict' })
        return res.json({ ok: true, path: fpath, url: `uploads/${encodeURIComponent(dest)}` })
      }
      fs.renameSync(tmp, fpath)
      tmp = null
      res.json({ ok: true, path: fpath, url: `uploads/${encodeURIComponent(dest)}` })
    } catch (err) {
      if (tmp) try { fs.unlinkSync(tmp) } catch {}
      res.status(err.status || 500).json({ error: err.message })
    }
  })

  // Voice memo transcription: Deepgram if configured, else OpenAI Whisper
  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!config.deepgramKey && !config.openaiKey) return res.status(503).json({ error: 'No transcription key configured (FEATHER_DEEPGRAM_API_KEY or FEATHER_OPENAI_API_KEY)' })
      const audio = await readBounded(req, MAX_AUDIO_BYTES, 'audio exceeds 25 MB limit')
      if (!audio.length) return res.status(400).json({ error: 'The recording is empty.' })
      const contentType = String(req.headers['content-type'] || 'audio/webm').split(';')[0].trim()
      if (config.deepgramKey) {
        const transcript = await deepgramTranscribe({ key: config.deepgramKey, audio, contentType, fetchImpl })
        return res.json({ text: transcript, transcript })
      }
      const ext = ({ 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/mp4': 'mp4', 'video/mp4': 'mp4', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'video/webm': 'webm' })[contentType] || 'webm'
      const form = new FormData()
      form.append('file', new Blob([audio], { type: contentType }), `voice.${ext}`)
      form.append('model', 'whisper-1')
      const oa = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.openaiKey}` },
        body: form,
        signal: AbortSignal.timeout(120_000),
      })
      if (!oa.ok) return res.status(oa.status >= 400 && oa.status < 600 ? oa.status : 502).json({ error: `Whisper HTTP ${oa.status}` })
      const data = await oa.json()
      const transcript = String(data?.text || '').trim()
      res.json({ text: transcript, transcript })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })
}
