// Pure helpers for terminal keys, paste, clipboard I/O, selection extraction, and OSC filtering.

import type { IconName } from '../components/Icon'

export type QuickKey = {
  icon?: IconName
  label: string
  title: string
  raw: string | ((appCursor: boolean) => string)
  key?: string
  repeat?: boolean
  wide?: boolean
}

const arrow = (c: string) => (app: boolean) => (app ? `\x1bO${c}` : `\x1b[${c}`)

export const TOP_ROW: QuickKey[] = [
  { label: 'Esc', title: 'Escape', raw: '\x1b', key: 'Escape' },
  { label: 'Tab', title: 'Tab', raw: '\t', key: 'Tab' },
  { label: 'Shift Tab', title: 'Shift+Tab', raw: '\x1b[Z' },
  { label: '^C', title: 'Ctrl+C', raw: '\x03', key: 'C-c' },
]

export const ARROW_ROW: QuickKey[] = [
  { label: '', icon: 'left', title: 'Left', raw: arrow('D'), key: 'Left', repeat: true },
  { label: '', icon: 'up', title: 'Up', raw: arrow('A'), key: 'Up', repeat: true },
  { label: '', icon: 'down', title: 'Down', raw: arrow('B'), key: 'Down', repeat: true },
  { label: '', icon: 'right', title: 'Right', raw: arrow('C'), key: 'Right', repeat: true },
  { label: '', icon: 'enter', title: 'Enter', raw: '\r', key: 'Enter', wide: true },
]

// Shell view only: it runs inside tmux, so these send the tmux prefix (Ctrl+B) and a window command.
export const TAB_ROW: QuickKey[] = [
  { label: 'Prev', title: 'Previous tab', raw: '\x02p' },
  { label: 'Next', title: 'Next tab', raw: '\x02n' },
  { label: 'New tab', title: 'New tab', raw: '\x02c' },
  { label: 'Rename', title: 'Rename tab: type the name in the bottom line, then Enter', raw: '\x02,' },
]

const BRACKET_START = '\x1b[200~'
const BRACKET_END = '\x1b[201~'

// Normalize CRLF/LF to CR (matching xterm.js and tmux paste-buffer) and wrap in bracketed
// paste escapes when DEC mode 2004 is enabled so multi-line pastes do not auto-execute.
export function formatTerminalPaste(text: string, bracketed: boolean): string {
  if (!text) return ''
  const normalized = text.replace(/\r?\n/g, '\r')
  if (!bracketed) return normalized
  const safe = normalized.replaceAll(BRACKET_START, '').replaceAll(BRACKET_END, '')
  return `${BRACKET_START}${safe}${BRACKET_END}`
}

export type ClipboardReadResult =
  | { ok: true; text: string }
  | { ok: false; text: ''; reason: 'unavailable' | 'empty' | 'denied' }

export async function readClipboardText(
  clip?: Pick<Clipboard, 'readText'> | null,
): Promise<ClipboardReadResult> {
  if (!clip || typeof clip.readText !== 'function') {
    return { ok: false, text: '', reason: 'unavailable' }
  }
  try {
    const text = await clip.readText()
    if (!text) return { ok: false, text: '', reason: 'empty' }
    return { ok: true, text }
  } catch {
    return { ok: false, text: '', reason: 'denied' }
  }
}

export async function writeClipboardText(
  text: string,
  clip?: Pick<Clipboard, 'writeText'> | null,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): Promise<boolean> {
  if (!text) return false
  if (clip && typeof clip.writeText === 'function') {
    try {
      await clip.writeText(text)
      return true
    } catch {}
  }
  if (!doc?.body) return false
  const ta = doc.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'
  doc.body.appendChild(ta)
  ta.select()
  ta.setSelectionRange(0, text.length)
  let ok = false
  try { ok = doc.execCommand('copy') } catch {}
  ta.remove()
  return ok
}

export function extractSelectionIn(
  container: Node | null | undefined,
  sel: Selection | null | undefined,
): string {
  if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) return ''
  const anchorInside = !!sel.anchorNode && container.contains(sel.anchorNode)
  const focusInside = !!sel.focusNode && container.contains(sel.focusNode)
  if (!anchorInside && !focusInside) return ''
  return sel.toString()
}

// Strip OSC 10 / 11 dynamic color query/set sequences unsupported by ghostty-vt's no-allocator WASM build.
export function createOscFilter() {
  let pending = ''
  return (chunk: string): string => {
    const data = pending + chunk
    pending = ''
    let out = ''
    let i = 0
    while (i < data.length) {
      const idx = data.indexOf('\x1b]', i)
      if (idx === -1) { out += data.slice(i); break }
      out += data.slice(i, idx)
      const rest = data.slice(idx + 2)
      if (rest.length < 3 && (rest === '' || rest === '1' || rest === '10' || rest === '11')) {
        pending = data.slice(idx)
        break
      }
      const isOsc10Or11 = rest.startsWith('10;') || rest.startsWith('11;')
      if (!isOsc10Or11) {
        out += '\x1b]'
        i = idx + 2
        continue
      }
      const bel = data.indexOf('\x07', idx + 2)
      const st = data.indexOf('\x1b\\', idx + 2)
      let end = -1
      let step = 0
      if (bel !== -1 && (st === -1 || bel < st)) { end = bel; step = 1 }
      else if (st !== -1) { end = st; step = 2 }
      if (end === -1) {
        if (data.length - idx < 256) { pending = data.slice(idx); break }
        i = idx + 2
      } else {
        i = end + step
      }
    }
    return out
  }
}
