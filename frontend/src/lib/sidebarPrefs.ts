export const SIDEBAR_COLLAPSED_KEY = 'feather3-sidebar-collapsed'
export const NAV_EXPANDED_KEY = 'feather3-nav-expanded'
export const COLLAPSED_SECTIONS_KEY = 'feather3-collapsed-sections'

export interface StorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

function defaultStorage(): StorageLike | undefined {
  if (typeof window === 'undefined') return undefined
  try { return window.localStorage } catch { return undefined }
}

export function readBoolPref(key: string, fallback: boolean, storage: StorageLike | undefined = defaultStorage()): boolean {
  try {
    const raw = storage?.getItem(key)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch (err) {
    console.warn(`[sidebar-prefs] failed reading ${key}:`, err)
  }
  return fallback
}

export function writeBoolPref(key: string, value: boolean, storage: StorageLike | undefined = defaultStorage()) {
  try {
    storage?.setItem(key, value ? '1' : '0')
  } catch (err) {
    console.warn(`[sidebar-prefs] failed writing ${key}:`, err)
  }
}

export function readStringSetPref(key: string, storage: StorageLike | undefined = defaultStorage()): Set<string> {
  try {
    const raw = storage?.getItem(key)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return new Set(parsed.filter((x): x is string => typeof x === 'string'))
  } catch (err) {
    console.warn(`[sidebar-prefs] failed reading ${key}:`, err)
  }
  return new Set()
}

export function writeStringSetPref(key: string, set: Set<string>, storage: StorageLike | undefined = defaultStorage()) {
  try {
    storage?.setItem(key, JSON.stringify([...set]))
  } catch (err) {
    console.warn(`[sidebar-prefs] failed writing ${key}:`, err)
  }
}

export function toggleInSet(set: Set<string>, item: string): Set<string> {
  const next = new Set(set)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  return next
}
