// Subpath-safe URL builders so Feather v3 works identically at `/` and `/v3/`.

export function mountPrefix(): string {
  const path = window.location.pathname
  if (path === '/v3' || path.startsWith('/v3/')) return '/v3'
  const base = document.querySelector('base')?.getAttribute('href')
  if (base && base.startsWith('/')) return base.replace(/\/+$/, '')
  return ''
}

export function apiUrl(rel: string): string {
  const clean = rel.startsWith('/') ? rel : `/${rel}`
  return `${mountPrefix()}${clean}`
}

export function wsUrl(rel: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}${apiUrl(rel)}`
}

export function fileUrl(absPath: string, version?: number): string {
  const base = apiUrl(`/api/file?path=${encodeURIComponent(absPath)}`)
  return version ? `${base}&v=${version}` : base
}

export function pageUrl(absPath: string, version?: number): string {
  const encoded = absPath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
  const base = apiUrl(`/api/page/${encoded}`)
  return version ? `${base}?v=${version}` : base
}

export function isLocalFileHref(href: string | null): string | null {
  if (!href) return null
  const trimmed = href.trim()
  if (/^file:\/\//i.test(trimmed)) return decodeURIComponent(trimmed.slice(7))
  if (trimmed.startsWith('~/') || (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/api/'))) {
    return trimmed
  }
  return null
}

export function fileKind(target: string): 'md' | 'html' | 'image' | 'pdf' | 'video' | 'audio' | 'text' {
  const ext = (target.split('?')[0].split('.').pop() || '').toLowerCase()
  if (ext === 'md' || ext === 'markdown') return 'md'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (['mp4', 'webm', 'mov'].includes(ext)) return 'video'
  if (['mp3', 'wav', 'm4a', 'ogg'].includes(ext)) return 'audio'
  return 'text'
}
