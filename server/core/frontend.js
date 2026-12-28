import fs from 'node:fs'
import path from 'node:path'
import express from 'express'

// Old, open tabs continue to fetch hashed chunks, even after an upgrade.
// Index and service worker always revalidate. Never turn a missing chunk,
// manifest, worker or icon into a successful HTML response.
export function installFrontend(app, staticDir) {
  if (!fs.existsSync(staticDir)) return
  const mount = (prefix, folder, options = {}) => {
    app.use(prefix, express.static(path.join(staticDir, folder), { ...options, fallthrough: false }))
    app.use(prefix, (_err, _req, res, _next) => res.status(404).type('text/plain').send('Asset not found'))
  }
  mount('/assets', 'assets', { immutable: true, maxAge: '1y' })
  mount('/mobile', 'mobile')
  app.get(['/', '/index.html'], (req, res, next) => {
    if (req.get('X-Feather-Previous-Mount') !== '/v3') return next()
    // The promoting proxy supplies a fixed marker. Never interpolate a request
    // value. This lets root reuse this app's pending uploads, not another app's.
    fs.readFile(path.join(staticDir, 'index.html'), 'utf8', (err, body) => {
      if (err) return next(err)
      res.set('Cache-Control', 'no-store').type('html')
      res.send(body.replace('<head>', '<head><meta name="feather-previous-mount" content="/v3">'))
    })
  })
  app.use(express.static(staticDir, {
    setHeaders: (res, filePath) => {
      if (/\.html$|\/(?:sw\.js|manifest\.json)$/.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
      }
    },
  }))
  app.get(['/sw.js', '/manifest.json'], (_req,res) => res.sendStatus(404))
  app.get('{*spa}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    res.sendFile('index.html', { root: staticDir })
  })
}
