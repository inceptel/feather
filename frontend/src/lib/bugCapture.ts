import { resizeImage } from './attachments'

export interface BugContext {
  route: string
  url: string
  hash: string
  sourceSessionId: string | null
  sourceChatTitle: string | null
  viewport: string
  userAgent: string
  buildVersion: string
  recentErrors: string[]
}

export interface ScreenCaptureResult {
  blob: Blob | null
  error: string | null
}

const MAX_RECENT_ERRORS = 15
const recentErrors: string[] = []
let captureInstalled = false

function pushError(raw: unknown) {
  const msg = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 240)
  if (!msg) return
  recentErrors.push(`${new Date().toISOString().slice(11, 19)} ${msg}`)
  if (recentErrors.length > MAX_RECENT_ERRORS) recentErrors.splice(0, recentErrors.length - MAX_RECENT_ERRORS)
}

export function installBugErrorCapture(): void {
  if (captureInstalled || typeof window === 'undefined') return
  captureInstalled = true
  window.addEventListener('error', (ev) => {
    pushError(ev.error?.stack || ev.message || 'window error')
  })
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason
    pushError(r?.stack || r?.message || String(r || 'unhandled rejection'))
  })
  const origError = console.error
  console.error = (...args: unknown[]) => {
    pushError(args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : '')).filter(Boolean).join(' '))
    origError.apply(console, args)
  }
}

export function getRecentErrors(): string[] {
  return [...recentErrors]
}

export function collectBugContext(opts: {
  routeKind: string
  sourceSessionId: string | null
  sourceChatTitle: string | null
  buildVersion?: string
}): BugContext {
  const hasWin = typeof window !== 'undefined'
  return {
    route: opts.routeKind || 'unknown',
    url: hasWin ? window.location.href : '',
    hash: hasWin ? window.location.hash : '',
    sourceSessionId: opts.sourceSessionId || null,
    sourceChatTitle: opts.sourceChatTitle || null,
    viewport: hasWin ? `${window.innerWidth}x${window.innerHeight}` : '',
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    buildVersion: opts.buildVersion || '',
    recentErrors: getRecentErrors(),
  }
}

export async function captureScreenBlob(): Promise<ScreenCaptureResult> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { blob: null, error: 'Screen capture unavailable outside browser' }
  }
  try {
    const mod = await import('html2canvas-pro')
    const html2canvas = mod.default
    const target = document.getElementById('root') || document.body
    const bg = window.getComputedStyle(document.body).backgroundColor || '#0b0f14'
    const canvas = await html2canvas(target, {
      width: window.innerWidth,
      height: window.innerHeight,
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight,
      x: 0,
      y: 0,
      scale: Math.min(window.devicePixelRatio || 1, 2),
      useCORS: true,
      allowTaint: false,
      logging: false,
      backgroundColor: bg,
      ignoreElements: (el) => el instanceof HTMLElement && el.dataset.bugIgnore === 'true',
    })
    const raw = await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), 'image/png'))
    if (!raw) return { blob: null, error: 'Canvas export returned empty image' }
    const sized = await resizeImage(raw, 1600)
    return { blob: sized, error: null }
  } catch (err: any) {
    console.warn('[bug-capture] screenshot failed:', err)
    return { blob: null, error: err?.message || 'Could not capture screenshot' }
  }
}
