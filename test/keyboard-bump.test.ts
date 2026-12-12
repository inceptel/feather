import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_KEYBOARD_BUMP_PX,
  KEYBOARD_BUMP_CSS_VAR,
  KEYBOARD_BUMP_STORAGE_KEY,
  MAX_KEYBOARD_BUMP_PX,
  clampKeyboardBumpPx,
  createKeyboardBumpController,
  formatBumpLines,
} from '../frontend/src/lib/keyboardBump.ts'
import {
  COLLAPSED_SECTIONS_KEY,
  NAV_EXPANDED_KEY,
  SIDEBAR_COLLAPSED_KEY,
  readBoolPref,
  readStringSetPref,
  toggleInSet,
  writeBoolPref,
  writeStringSetPref,
} from '../frontend/src/lib/sidebarPrefs.ts'

function createMemoryEnv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial || {}))
  const cssVars = new Map<string, string>()
  return {
    store,
    cssVars,
    env: {
      storage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
      },
      setCssVar: (name: string, value: string) => { cssVars.set(name, value) },
    },
  }
}

test('keyboardBump defaults off on fresh device, toggles to 52px (~2 lines), and remembers custom height', () => {
  const { store, cssVars, env } = createMemoryEnv()
  const ctrl = createKeyboardBumpController(env)

  assert.deepEqual(ctrl.getSnapshot(), { enabled: false, px: DEFAULT_KEYBOARD_BUMP_PX, effectivePx: 0 })
  assert.equal(cssVars.get(KEYBOARD_BUMP_CSS_VAR), '0px')

  const seen: number[] = []
  const unsub = ctrl.subscribe(snap => seen.push(snap.effectivePx))

  ctrl.toggle()
  assert.deepEqual(ctrl.getSnapshot(), { enabled: true, px: 52, effectivePx: 52 })
  assert.equal(cssVars.get(KEYBOARD_BUMP_CSS_VAR), '52px')
  assert.equal(formatBumpLines(52), '~2.3 lines')

  ctrl.step(8)
  assert.deepEqual(ctrl.getSnapshot(), { enabled: true, px: 60, effectivePx: 60 })
  assert.equal(cssVars.get(KEYBOARD_BUMP_CSS_VAR), '60px')

  // Toggling off disables the bump while remembering 60px for the next enable
  ctrl.toggle()
  assert.deepEqual(ctrl.getSnapshot(), { enabled: false, px: 60, effectivePx: 0 })
  assert.equal(cssVars.get(KEYBOARD_BUMP_CSS_VAR), '0px')

  ctrl.toggle()
  assert.deepEqual(ctrl.getSnapshot(), { enabled: true, px: 60, effectivePx: 60 })
  assert.equal(cssVars.get(KEYBOARD_BUMP_CSS_VAR), '60px')
  assert.deepEqual(seen, [52, 60, 0, 60])
  unsub()

  // New controller on same device restores persisted state; another device starts at 0px
  const reloaded = createKeyboardBumpController(env)
  assert.deepEqual(reloaded.getSnapshot(), { enabled: true, px: 60, effectivePx: 60 })
  assert.ok(store.has(KEYBOARD_BUMP_STORAGE_KEY))

  const otherDevice = createKeyboardBumpController(createMemoryEnv().env)
  assert.deepEqual(otherDevice.getSnapshot(), { enabled: false, px: DEFAULT_KEYBOARD_BUMP_PX, effectivePx: 0 })
})

test('keyboardBump clamps bounds, disables cleanly at 0px, and tolerates corrupt storage', () => {
  assert.equal(clampKeyboardBumpPx(-20), 0)
  assert.equal(clampKeyboardBumpPx(999), MAX_KEYBOARD_BUMP_PX)
  assert.equal(clampKeyboardBumpPx(47.6), 48)

  const { cssVars, env } = createMemoryEnv()
  const ctrl = createKeyboardBumpController(env)

  ctrl.setPx(999)
  assert.equal(ctrl.getSnapshot().effectivePx, MAX_KEYBOARD_BUMP_PX)
  assert.equal(cssVars.get(KEYBOARD_BUMP_CSS_VAR), `${MAX_KEYBOARD_BUMP_PX}px`)

  ctrl.setPx(0)
  assert.equal(ctrl.getSnapshot().enabled, false)
  assert.equal(ctrl.getSnapshot().effectivePx, 0)
  assert.equal(ctrl.getSnapshot().px, MAX_KEYBOARD_BUMP_PX, 'remembered px stays non-zero when dragged to 0')

  // Corrupt JSON falls back safely
  const corrupt = createMemoryEnv({ [KEYBOARD_BUMP_STORAGE_KEY]: '{not-json' })
  const fromCorrupt = createKeyboardBumpController(corrupt.env)
  assert.deepEqual(fromCorrupt.getSnapshot(), { enabled: false, px: DEFAULT_KEYBOARD_BUMP_PX, effectivePx: 0 })

  // Legacy plain number string is accepted
  const legacy = createMemoryEnv({ [KEYBOARD_BUMP_STORAGE_KEY]: '64' })
  const fromLegacy = createKeyboardBumpController(legacy.env)
  assert.deepEqual(fromLegacy.getSnapshot(), { enabled: true, px: 64, effectivePx: 64 })
  assert.equal(legacy.cssVars.get(KEYBOARD_BUMP_CSS_VAR), '64px')
})

test('sidebarPrefs persists per-device collapse toggles and collapsed chat sections safely', () => {
  const { env } = createMemoryEnv()
  assert.equal(readBoolPref(SIDEBAR_COLLAPSED_KEY, false, env.storage), false)
  assert.equal(readBoolPref(NAV_EXPANDED_KEY, false, env.storage), false)

  writeBoolPref(SIDEBAR_COLLAPSED_KEY, true, env.storage)
  writeBoolPref(NAV_EXPANDED_KEY, true, env.storage)
  assert.equal(readBoolPref(SIDEBAR_COLLAPSED_KEY, false, env.storage), true)
  assert.equal(readBoolPref(NAV_EXPANDED_KEY, false, env.storage), true)

  const initial = readStringSetPref(COLLAPSED_SECTIONS_KEY, env.storage)
  assert.equal(initial.size, 0)
  const s1 = toggleInSet(initial, 'Older')
  const s2 = toggleInSet(s1, 'Pinned')
  writeStringSetPref(COLLAPSED_SECTIONS_KEY, s2, env.storage)
  assert.deepEqual([...readStringSetPref(COLLAPSED_SECTIONS_KEY, env.storage)].sort(), ['Older', 'Pinned'])
  assert.deepEqual([...toggleInSet(s2, 'Older')], ['Pinned'])

  // Corrupt section storage falls back to empty set
  const corrupt = createMemoryEnv({ [COLLAPSED_SECTIONS_KEY]: '{bad' })
  assert.equal(readStringSetPref(COLLAPSED_SECTIONS_KEY, corrupt.env.storage).size, 0)
})
