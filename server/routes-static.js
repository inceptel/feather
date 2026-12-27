import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import { renderInboxPwaHtml } from './core/inbox-actions.js'

// Static built frontend: immutable assets (404 if missing!), no-store HTML, dot-dir safe root
export function installStaticRoutes(app, { config }) {
  if (!fs.existsSync(config.staticDir)) return
  app.use('/assets', express.static(path.join(config.staticDir, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }))
  app.use('/assets', (_err, _req, res, _next) => res.status(404).type('text/plain').send('Asset not found'))
  app.use(express.static(config.staticDir, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    },
  }))
  app.get('/inbox', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    res.type('html').send(renderInboxPwaHtml(config.staticDir))
  })
  app.get('{*spa}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    res.sendFile('index.html', { root: config.staticDir })
  })
}
