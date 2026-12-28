export const KEYBOARD_BUMP_STORAGE_KEY = 'feather3-keyboard-bump'
export const KEYBOARD_BUMP_CSS_VAR = '--keyboard-bump'
export const DEFAULT_KEYBOARD_BUMP_PX = 52
export const MIN_KEYBOARD_BUMP_PX = 0
export const MAX_KEYBOARD_BUMP_PX = 180
export const KEYBOARD_BUMP_STEP_PX = 8
export const COMPOSER_LINE_HEIGHT_PX = 22.4

export interface KeyboardBumpSnapshot {
  enabled: boolean
  px: number
  effectivePx: number
}

export interface KeyboardBumpEnv {
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  setCssVar?: (name: string, value: string) => void
}

function defaultEnv(): KeyboardBumpEnv {
  if (typeof window === 'undefined') return {}
  let storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
  try { storage = window.localStorage } catch { storage = undefined }
  const setCssVar = typeof document !== 'undefined'
    ? (name: string, value: string) => { document.documentElement.style.setProperty(name, value) }
    : undefined
  return { storage, setCssVar }
}

export function clampKeyboardBumpPx(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_KEYBOARD_BUMP_PX
  return Math.max(MIN_KEYBOARD_BUMP_PX, Math.min(MAX_KEYBOARD_BUMP_PX, Math.round(value)))
}

export function formatBumpLines(px: number): string {
  const lines = px / COMPOSER_LINE_HEIGHT_PX
  return `~${lines.toFixed(1)} lines`
}

function readStoredState(env: KeyboardBumpEnv): { enabled: boolean; px: number } {
  try {
    const raw = env.storage?.getItem(KEYBOARD_BUMP_STORAGE_KEY)
    if (!raw) return { enabled: false, px: DEFAULT_KEYBOARD_BUMP_PX }
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'number') {
      const clamped = clampKeyboardBumpPx(parsed)
      return clamped > 0 ? { enabled: true, px: clamped } : { enabled: false, px: DEFAULT_KEYBOARD_BUMP_PX }
    }
    if (parsed && typeof parsed === 'object') {
      const rawPx = Number((parsed as { px?: unknown }).px)
      const clamped = Number.isFinite(rawPx) ? clampKeyboardBumpPx(rawPx) : DEFAULT_KEYBOARD_BUMP_PX
      const px = clamped > 0 ? clamped : DEFAULT_KEYBOARD_BUMP_PX
      const enabled = Boolean((parsed as { enabled?: unknown }).enabled) && clamped > 0
      return { enabled, px }
    }
  } catch (err) {
    console.warn('[keyboard-bump] failed to read setting:', err)
  }
  return { enabled: false, px: DEFAULT_KEYBOARD_BUMP_PX }
}

function writeStoredState(env: KeyboardBumpEnv, state: { enabled: boolean; px: number }) {
  try {
    env.storage?.setItem(KEYBOARD_BUMP_STORAGE_KEY, JSON.stringify({ enabled: state.enabled, px: state.px }))
  } catch (err) {
    console.warn('[keyboard-bump] failed to persist setting:', err)
  }
}

export function createKeyboardBumpController(env: KeyboardBumpEnv = defaultEnv()) {
  let { enabled, px } = readStoredState(env)
  const listeners = new Set<(snap: KeyboardBumpSnapshot) => void>()

  function getSnapshot(): KeyboardBumpSnapshot {
    const effectivePx = enabled ? px : 0
    return { enabled, px, effectivePx }
  }

  function apply() {
    const effectivePx = enabled ? px : 0
    env.setCssVar?.(KEYBOARD_BUMP_CSS_VAR, `${effectivePx}px`)
  }

  function emit() {
    apply()
    writeStoredState(env, { enabled, px })
    const snap = getSnapshot()
    for (const fn of listeners) fn(snap)
  }

  function subscribe(fn: (snap: KeyboardBumpSnapshot) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }

  function setEnabled(next: boolean) {
    if (next && px <= 0) px = DEFAULT_KEYBOARD_BUMP_PX
    if (enabled === next) return
    enabled = next
    emit()
  }

  function toggle() {
    setEnabled(!enabled)
  }

  function setPx(nextPx: number) {
    const clamped = clampKeyboardBumpPx(nextPx)
    if (clamped === 0) {
      if (!enabled) return
      enabled = false
      emit()
      return
    }
    if (enabled && px === clamped) return
    enabled = true
    px = clamped
    emit()
  }

  function step(delta: number) {
    const current = enabled ? px : 0
    setPx(current + delta)
  }

  apply()

  return { getSnapshot, subscribe, setEnabled, toggle, setPx, step, apply }
}

// Keep a saved bump on disk if this browser has switched to a mouse.
export const keyboardBumpController = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0
  ? createKeyboardBumpController() : null
