import fs from 'node:fs'
import path from 'node:path'
import { installFrontend } from './core/frontend.js'

// Static built frontend: immutable assets (404 if missing!), no-store HTML, dot-dir safe root
export function installStaticRoutes(app, { config }) {
  if (!fs.existsSync(config.staticDir)) return
  app.get('/inbox', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    res.type('html').send(renderInboxPwaHtml(config.staticDir))
  })
  installFrontend(app, config.staticDir)
}

export function renderInboxPwaHtml(staticDir) {
  return fs.readFileSync(path.join(staticDir, 'index.html'), 'utf8')
    .replace(/<meta name="apple-mobile-web-app-title"[^>]*>/, '<meta name="apple-mobile-web-app-title" content="Feather Inbox" />')
    .replace(/<link rel="manifest"[^>]*>/, '<link rel="manifest" href="./inbox-manifest.json" />')
    .replace(/<title>[^<]*<\/title>/, '<title>Feather Inbox</title>')
}
