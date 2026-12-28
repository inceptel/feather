import express from 'express'
import fs from 'node:fs'
import path from 'node:path'

// Mount after Feather's origin and read-only checks, ahead of the generic
// JSON parser. Never include a draft, model output or parser error in logs.
export function installTyping(app, { model, stateDir, readOnly, create, now = Date.now, idleMs = 180_000 }) {
  const enabled = !!(model && !readOnly && process.features.typescript)
  let busy = false, next = 0, closed = false, warned = false
  let filter, cwd, timer, active
  function stop() {
    clearTimeout(timer)
    filter?.stop()
    filter = undefined
    if (cwd) {
      try { fs.rmdirSync(cwd) }
      catch (e) { if (e.code !== 'ENOENT') console.warn('[typing] could not remove empty working directory') }
      cwd = undefined
    }
  }
  function close() {
    closed = true
    active?.abort()
    stop()
  }
  const parse = express.json({ limit: 4800, inflate: false })
  app.post('/api/typing/check', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!enabled || closed) return res.sendStatus(404)
    if (!req.get('origin') || req.get('X-Feather-Typing') !== '1' ||
        (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin')) return res.sendStatus(403)
    if (!req.is('application/json')) return res.sendStatus(415)
    parse(req, res, err => {
      if (err) return res.sendStatus(err.status === 413 ? 413 : 400)
      next()
    })
  }, async (req, res) => {
    if (busy || now() < next) return res.sendStatus(429)
    busy = true
    let used = false
    const ac = active = new AbortController()
    const abort = () => ac.abort()
    res.on('close', abort)
    try {
      const [{ validSample }, { checkedEdits }] = await Promise.all([
        import('../../frontend/src/writing/window.ts'), import('../../frontend/src/writing/edits.ts'),
      ])
      if (!validSample(req.body)) return res.sendStatus(400)
      const start = create || (await import('../../services/typing/codex.mjs')).startFilter
      if (closed || ac.signal.aborted) return
      clearTimeout(timer)
      used = true
      next = now() + 1050
      if (!filter || filter.closed()) {
        stop()
        cwd = fs.mkdtempSync(path.join(stateDir, 'typing-'))
        filter = start({ cwd, model })
      }
      const result = await filter.correct(req.body, ac.signal)
      if (!ac.signal.aborted) {
        const edits = checkedEdits(req.body, result, false).map(c => [c.from, c.to])
        res.json({ edits })
      }
    } catch (e) {
      if (ac.signal.aborted) return
      if (!warned) {
        warned = true
        console.warn('[typing] check unavailable, verify Codex sign-in, model and allowance')
      }
      res.sendStatus(e?.message === 'Reserve' ? 429 : 503)
    } finally {
      res.off('close', abort)
      active = undefined
      busy = false
      if (used && cwd && !closed) {
        clearTimeout(timer)
        timer = setTimeout(stop, idleMs)
        timer.unref()
      }
    }
  })
  return { enabled, close }
}
