import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { httpError } from '../config.js'

const MAX_AUDIO_BYTES = 25 * 1024 * 1024

function expandTilde(p, home) {
  if (p === '~') return home
  return typeof p === 'string' && p.startsWith('~/') ? path.join(home, p.slice(2)) : p
}

async function readBounded(req, maxBytes, message) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) throw httpError(413, message)
    chunks.push(chunk)
  }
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

export function installFileRoutes(app, { config, fetchImpl = globalThis.fetch }) {
  fs.mkdirSync(config.uploadsDir, { recursive: true, mode: 0o700 })

  // List directory entries
  app.get('/api/files', (req, res) => {
    const raw = typeof req.query.dir === 'string' ? expandTilde(req.query.dir, config.home) : config.projectsDir
    if (!raw || !raw.startsWith('/') || raw.includes('\0')) return res.status(400).json({ error: 'invalid dir' })
    const dir = path.resolve(raw)
    try {
      const ents = fs.readdirSync(dir, { withFileTypes: true })
      const entries = ents
        .filter(e => !e.name.startsWith('.'))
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

  // Read any local file
  app.get('/api/file', (req, res) => {
    const raw = typeof req.query.path === 'string' ? expandTilde(req.query.path.replace(/:\d+(?::\d+)?$/, ''), config.home) : null
    if (!raw || !raw.startsWith('/') || raw.includes('\0')) return res.status(400).json({ error: 'invalid path' })
    const fpath = path.resolve(raw)
    if (!fs.existsSync(fpath)) return res.status(404).json({ error: 'not found' })
    try {
      if (fs.statSync(fpath).isDirectory()) return res.status(400).json({ error: 'path is a directory' })
      res.sendFile(fpath, { dotfiles: 'allow' })
    } catch (err) { res.status(500).json({ error: err.message }) }
  })

  // Serve live HTML pages with relative assets (e.g. /api/page/home/user/projects/x/front.html)
  app.get('/api/page/{*filepath}', (req, res) => {
    const parts = Array.isArray(req.params.filepath) ? req.params.filepath : [req.params.filepath]
    const raw = '/' + parts.join('/')
    if (raw.includes('\0')) return res.status(400).json({ error: 'invalid path' })
    let fpath = path.resolve(raw)
    if (!fs.existsSync(fpath)) return res.status(404).json({ error: 'not found' })
    try {
      if (fs.statSync(fpath).isDirectory()) {
        const idx = path.join(fpath, 'index.html')
        if (!fs.existsSync(idx)) return res.status(404).json({ error: 'no index.html in directory' })
        fpath = idx
      }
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

  // Deepgram voice memo transcription
  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!config.deepgramKey) return res.status(503).json({ error: 'FEATHER_DEEPGRAM_API_KEY not configured' })
      const audio = await readBounded(req, MAX_AUDIO_BYTES, 'audio exceeds 25 MB limit')
      const contentType = req.headers['content-type'] || 'audio/webm'
      const dg = await fetchImpl('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true', {
        method: 'POST',
        headers: { Authorization: `Token ${config.deepgramKey}`, 'Content-Type': contentType },
        body: audio,
        signal: AbortSignal.timeout(30_000),
      })
      if (!dg.ok) return res.status(502).json({ error: `Deepgram HTTP ${dg.status}` })
      const data = await dg.json()
      const transcript = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || ''
      res.json({ text: transcript })
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message })
    }
  })
}
