import { resizeImage } from './attachments'
import { installedApp } from './navigation'

export interface BugContext {
  route: string
  url: string
  hash: string
  sourceSessionId: string | null
  sourceChatTitle: string | null
  viewport: string
  layout?: ReturnType<typeof measureLayout>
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

// Capture the original view before the report form can bring up its keyboard.
function measureLayout() {
  const probe = document.createElement('div')
  const sides = ['top', 'right', 'bottom', 'left']
  probe.style.cssText = 'position:fixed;visibility:hidden;padding:' + sides.map(side => 'env(safe-area-inset-' + side + ',0px)').join(' ')
  document.body.appendChild(probe)
  try {
    const css = getComputedStyle(probe)
    const vv = window.visualViewport
    return {
      installed: installedApp(),
      innerHeight: window.innerHeight,
      visualHeight: vv?.height,
      offsetTop: vv?.offsetTop,
      offsetLeft: vv?.offsetLeft,
      rootHeight: document.getElementById('root')?.getBoundingClientRect().height,
      bodyHeight: document.body.getBoundingClientRect().height,
      screenHeight: screen.height,
      safeArea: sides.map(side => parseFloat(css.getPropertyValue('padding-' + side))),
    }
  } finally { probe.remove() }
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
    layout: hasWin && typeof document !== 'undefined' ? measureLayout() : undefined,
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
    const width = Math.max(window.innerWidth, target.clientWidth)
    const height = Math.max(window.innerHeight, target.clientHeight, document.body.clientHeight)
    const canvas = await html2canvas(target, {
      width, height, windowWidth: width, windowHeight: height,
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
