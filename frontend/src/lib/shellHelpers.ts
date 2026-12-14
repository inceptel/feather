import { fetchHealth } from '../api'
import type { RouteView } from '../components/Sidebar'

// The folder is part of the hash, so the hashchange round-trip and a reload keep it.
const FILES_DIR_PREFIX = 'files?dir='
function safeDecode(s: string): string {
  try { return decodeURIComponent(s) } catch (e) { console.warn('[route] bad folder in hash:', e); return '' }
}

export function routeFromHash(rawHash: string): RouteView {
  const hash = rawHash.replace(/^#/, '')
  if (hash === 'brief') return { kind: 'brief' }
  if (hash === 'wiki') return { kind: 'wiki' }
  if (hash === 'costs') return { kind: 'costs' }
  if (hash === 'scheduler' || hash === 'autopilot') return { kind: 'scheduler' }
  if (hash === 'files') return { kind: 'files' }
  if (hash.startsWith(FILES_DIR_PREFIX)) return { kind: 'files', dir: safeDecode(hash.slice(FILES_DIR_PREFIX.length)) || undefined }
  if (hash === 'shell' || hash === 'terminal') return { kind: 'shell' }
  const child = hash.match(/^([a-f0-9-]{36})\/(files|read|terminal|tabs|sidecar)(?:\/|$)/i)
  if (child) return { kind: 'chat', id: child[1], tab: child[2] === 'terminal' || child[2] === 'sidecar' ? child[2] : child[2] === 'files' ? 'page' : 'chat' }
  if (hash && hash.length >= 8) return { kind: 'chat', id: hash, tab: 'chat' }
  return { kind: 'inbox' }
}

export function hashForRoute(r: RouteView): string {
  if (r.kind === 'chat') return `#${r.id}`
  if (r.kind === 'inbox') return ''
  if (r.kind === 'files' && r.dir) return `#${FILES_DIR_PREFIX}${encodeURIComponent(r.dir)}`
  return `#${r.kind}`
}

export function updateFavicon(color: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link) }
  link.href = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="13" fill="${encodeURIComponent(color)}"/></svg>`
}

export async function checkStaleBuildVersion(buildVer: string) {
  if (!buildVer) return
  try {
    const h = await fetchHealth()
    if (h.version && h.version !== buildVer && sessionStorage.getItem('feather3-reloaded-ver') !== h.version) {
      sessionStorage.setItem('feather3-reloaded-ver', h.version)
      window.location.reload()
    }
  } catch (err) { console.warn('[health] version check failed:', err) }
}
