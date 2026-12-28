import fs from 'node:fs'
import { installFrontend } from './core/frontend.js'
import { renderInboxPwaHtml } from './core/inbox-actions.js'

// Static built frontend: immutable assets (404 if missing!), no-store HTML, dot-dir safe root
export function installStaticRoutes(app, { config }) {
  if (!fs.existsSync(config.staticDir)) return
  app.get('/inbox', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    res.type('html').send(renderInboxPwaHtml(config.staticDir))
  })
  installFrontend(app, config.staticDir)
}
