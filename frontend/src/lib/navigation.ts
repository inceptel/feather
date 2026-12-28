import type { SessionItem } from '../api'
import { apiUrl } from './path.ts'

export const sessionPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function hasEarlierApp() {
  return !!document.querySelector('meta[name="feather-previous-mount"][content="/v3"]')
}

// This installation also serves the Today page at /today/. The phone app shows it
// in place of the Inbox, which stays in the full layout.
// Never from inside a frame, so the app cannot end up holding itself.
export const hasToday = () => window.parent === window && hasEarlierApp()

export function isPhoneLayout() {
  const view = new URLSearchParams(location.search).get('layout')
  if (view === 'mobile' || view === 'desktop') return view === 'mobile'
  if (/^#(?:wiki|files|scheduler|autopilot|costs|shell|terminal|brief)(?:\?|$)/.test(location.hash)) return false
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
    if (base !== '/legacy' && Array.isArray(list) && list[0]?.agent) initialChat = list[0]
    return Array.isArray(list) ? list[0]?.id || null : undefined
  } catch (e) {
    console.warn('[bookmark] could not resolve chat link:', e)
    return undefined
  } finally { clearTimeout(timer) }
}

// A pre-upgrade bookmark may belong to a different transcript. No rewrites of
// the stored chats, and no guessing from similar titles or shared directories.
export async function resolveBookmark(): Promise<boolean> {
  const original = location.hash
  const hash = original.slice(1)
  if (hasEarlierApp() && /^(?:rooms?|channels?|feed|updates)(?:\/|$)/.test(hash)) {
    location.replace('/legacy/' + original)
    return true
  }
  const id = hash.split('/')[0]
  if (!sessionPattern.test(id)) return false
  const match = await lookup(apiUrl('/').replace(/\/$/, ''), id)
  if (location.hash !== original) return false
  if (match && match !== id && sessionPattern.test(match)) {
    history.replaceState(null, '', original.replace(id, match))
  } else if (match === null && hasEarlierApp() && await lookup('/legacy', id) === id && location.hash === original) {
    location.replace('/legacy/#' + id)
    return true
  }
  return false
}
