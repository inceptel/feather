// Subpath-safe URL builders so Feather v3 works under any mount prefix (`/`, `/v3/`, `/feather2/`, etc.).

const WEB_SCHEME_RE = /^(https?:|data:|blob:|mailto:|tel:)/i
const APP_ROUTES = ['/api/', '/uploads/', '/assets/', '/static/', '/vnc']

function currentLocation(): { protocol: string; host: string; pathname: string } {
  return typeof location === 'undefined'
    ? { protocol: 'http:', host: 'localhost', pathname: '/' }
    : location
}

export function appBasePath(pathname: string = currentLocation().pathname): string {
  const clean = pathname.replace(/\/+$/, '').replace(/\/inbox$/, '')
  if (clean && clean !== '/index.html') return clean
  if (typeof document !== 'undefined') {
    const base = document.querySelector('base')?.getAttribute('href')
    if (base && base.startsWith('/')) return base.replace(/\/+$/, '')
  }
  return ''
}

export function mountPrefix(): string {
  return appBasePath()
}

export function appUrl(route: string, pathname?: string): string {
  const clean = route.startsWith('/') ? route : `/${route}`
  return `${appBasePath(pathname)}${clean}`
}

export function apiUrl(rel: string): string {
  return appUrl(rel)
}

export function wsUrl(rel: string, appLocation = currentLocation()): string {
  const proto = appLocation.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${appLocation.host}${appUrl(rel, appLocation.pathname)}`
}

export function fileUrl(absPath: string, version?: number, download = false): string {
  const base = apiUrl(`/api/file?path=${encodeURIComponent(absPath)}`)
  const qs = [version ? `v=${version}` : '', download ? 'download=1' : ''].filter(Boolean).join('&')
  return qs ? `${base}&${qs}` : base
}

export function pageUrl(absPath: string, version?: number): string {
  const encoded = absPath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
  const base = apiUrl(`/api/page/${encoded}`)
  return version ? `${base}?v=${version}` : base
}

export function localFilePath(src: string | null | undefined, pathname?: string): string | null {
  if (!src || typeof src !== 'string') return null
  const trimmed = src.trim()
  if (!trimmed || WEB_SCHEME_RE.test(trimmed)) return null
  if (APP_ROUTES.some(route => trimmed.startsWith(route) || trimmed.startsWith(appUrl(route, pathname)))) return null
  let raw = trimmed
  if (/^file:\/\//i.test(raw)) {
    try {
      const u = new URL(raw)
      if (u.hostname && u.hostname !== 'localhost') return null
      raw = u.pathname
    } catch { return null }
  }
  if (!raw.startsWith('/') && !raw.startsWith('~/') && raw !== '~') return null
  if (raw.startsWith('//')) return null
  try { return decodeURIComponent(raw) } catch { return raw }
}

export function localFileUrl(src: string | null | undefined, pathname?: string): string | null {
  const p = localFilePath(src, pathname)
  return p ? appUrl(`/api/file?path=${encodeURIComponent(p)}`, pathname) : null
}

export function isLocalFileHref(href: string | null, pathname?: string): string | null {
  return localFilePath(href, pathname)
}

export function fileKind(target: string): 'md' | 'html' | 'image' | 'pdf' | 'video' | 'audio' | 'text' {
  const ext = (target.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase()
  if (ext === 'md' || ext === 'markdown') return 'md'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(ext)) return 'video'
  if (['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'].includes(ext)) return 'audio'
  return 'text'
}
