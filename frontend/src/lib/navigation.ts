import type { SessionItem } from '../api'
import { apiUrl } from './path.ts'

export const sessionPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function installedApp() {
  return matchMedia('(display-mode: standalone)').matches || !!(navigator as Navigator & { standalone?: boolean }).standalone
}

export function isPhoneLayout() {
  const view = new URLSearchParams(location.search).get('layout')
  if (view === 'mobile' || view === 'desktop') return view === 'mobile'
  if (/^#(?:wiki|files|scheduler|autopilot|costs|shell|terminal)(?:\?|$)/.test(location.hash)) return false
  return isPhoneDevice()
}

export function isPhoneDevice() {
  return /iPhone|iPod|Android.+Mobile/i.test(navigator.userAgent) ||
    ((navigator.maxTouchPoints > 0 || matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window) && Math.min(screen.width, innerWidth) <= 820)
}

export function desktopUrl(hash = '') {
  return '?layout=desktop' + (hash ? '#' + hash : '')
}

let initialChat: SessionItem | undefined
export function bookmarked(id: string | null) {
  return id === initialChat?.id ? initialChat : undefined
}

async function lookup(base: string, id: string) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 5000)
  try {
    const url = base + '/api/sessions?limit=1&includeArchived=1&id=' + encodeURIComponent(id)
    const response = await fetch(url, { signal: ac.signal, cache: 'no-store' })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return undefined
    const list = (await response.json()).sessions
    if (Array.isArray(list) && list[0]?.agent) initialChat = list[0]
    return Array.isArray(list) ? list[0]?.id || null : undefined
  } catch (e) {
    console.warn('[bookmark] could not resolve chat link:', e)
    return undefined
  } finally { clearTimeout(timer) }
}

// Resolve canonical session IDs for direct chat bookmarks.
export async function resolveBookmark(): Promise<boolean> {
  const original = location.hash
  const id = original.slice(1).split('/')[0]
  if (!sessionPattern.test(id)) return false
  const match = await lookup(apiUrl('/').replace(/\/$/, ''), id)
  if (location.hash !== original) return false
  if (match && match !== id && sessionPattern.test(match)) {
    history.replaceState(null, '', original.replace(id, match))
  }
  return false
}
