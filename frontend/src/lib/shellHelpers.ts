import { fetchHealth } from '../api'
import type { RouteView } from '../components/Sidebar'

export function routeFromHash(rawHash: string): RouteView {
  const hash = rawHash.replace(/^#/, '')
  if (hash === 'wiki') return { kind: 'wiki' }
  if (hash === 'costs') return { kind: 'costs' }
  if (hash === 'scheduler' || hash === 'autopilot') return { kind: 'scheduler' }
  if (hash === 'files') return { kind: 'files' }
  if (hash === 'shell' || hash === 'terminal') return { kind: 'shell' }
  if (hash && hash.length >= 8) return { kind: 'chat', id: hash, tab: 'chat' }
  return { kind: 'inbox' }
}

export function hashForRoute(r: RouteView): string {
  if (r.kind === 'chat') return `#${r.id}`
  if (r.kind === 'inbox') return ''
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
