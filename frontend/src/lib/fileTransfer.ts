import { downloadBlob } from './composerUtils.ts'
import { fileUrl } from './path.ts'

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  zip: 'application/zip',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
}

export function mimeForFilename(name: string): string {
  const ext = (name.split('.').pop() || '').toLowerCase()
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

export function isIosTouchDevice(
  nav: { userAgent?: string; platform?: string; maxTouchPoints?: number; standalone?: boolean } | undefined = typeof navigator !== 'undefined' ? (navigator as Navigator & { standalone?: boolean }) : undefined,
): boolean {
  if (!nav) return false
  if (nav.standalone === true) return true
  const ua = nav.userAgent || ''
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1
}

export function downloadPathFromHref(raw: string, origin = typeof location !== 'undefined' ? location.origin : '', mount = ''): string | null {
  const input = raw.trim()
  if (!input || /[\u0000-\u001f\u007f]/.test(input)) return null
  let url: URL
  try { url = new URL(input, origin || 'http://localhost') } catch { return null }
  if (origin && url.origin !== origin) return null
  const dl = url.searchParams.get('download')
  if (dl !== '1' && dl !== 'true') return null
  const mounts = [...new Set([mount, '', '/v3'])]
  if (!mounts.some(prefix => url.pathname === prefix + '/api/file')) return null
  const target = url.searchParams.get('path') || ''
  if (!target || !/^~?\/(?!\/)/.test(target) || /[\u0000-\u001f\u007f]/.test(target)) return null
  return target
}

export type ShareNavigator = {
  share?: (data: ShareData) => Promise<void>
  canShare?: (data?: ShareData) => boolean
  userAgent?: string
  platform?: string
  maxTouchPoints?: number
  standalone?: boolean
}

export function canShareFile(file: File, nav: ShareNavigator | undefined = typeof navigator !== 'undefined' ? (navigator as ShareNavigator) : undefined): boolean {
  if (!nav || typeof nav.share !== 'function') return false
  if (typeof nav.canShare !== 'function') return isIosTouchDevice(nav)
  try {
    return nav.canShare({ files: [file] })
  } catch {
    return false
  }
}

export async function fetchLocalFile(absPath: string, name: string, fetchImpl: typeof fetch = fetch): Promise<File> {
  const res = await fetchImpl(fileUrl(absPath, undefined, true), { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`)
  const blob = await res.blob()
  const type = blob.type && blob.type !== 'application/octet-stream' ? blob.type : mimeForFilename(name)
  return new File([blob], name, { type })
}

export type TransferOutcome = 'shared' | 'downloaded' | 'cancelled' | 'needs-tap'

export async function deliverFile(
  file: File,
  opts: {
    preferShare?: boolean
    nav?: ShareNavigator
    download?: (blob: Blob, name: string) => void
  } = {},
): Promise<TransferOutcome> {
  const nav = opts.nav ?? (typeof navigator !== 'undefined' ? (navigator as ShareNavigator) : undefined)
  const useShare = (opts.preferShare || isIosTouchDevice(nav)) && canShareFile(file, nav)
  if (useShare && nav?.share) {
    try {
      await nav.share({ files: [file], title: file.name })
      return 'shared'
    } catch (err) {
      const name = (err as { name?: string })?.name
      if (name === 'AbortError') return 'cancelled'
      if (name === 'NotAllowedError') return 'needs-tap'
      throw err
    }
  }
  const doDownload = opts.download ?? downloadBlob
  doDownload(file, file.name)
  return 'downloaded'
}
