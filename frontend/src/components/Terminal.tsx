import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { FitAddon, Terminal as GhosttyTerm, init } from 'ghostty-web'
import { fetchScreenText, sendKeys } from '../api'
import { wsUrl } from '../lib/path'

let wasmReady: Promise<void> | null = null
function ensureInit() {
  if (!wasmReady) wasmReady = init()
  return wasmReady
}

// On-screen keys for phones, where the soft keyboard has no arrows, Esc, or Tab.
// `raw` goes straight down the terminal socket; `key` is the tmux name used only if the socket is down.
// Arrows follow the terminal's cursor-key mode (DECCKM): CSI form normally, SS3 form in application mode.
type QuickKey = { label: string; title: string; raw: string | ((appCursor: boolean) => string); key?: string; repeat?: boolean }

const arrow = (c: string) => (app: boolean) => (app ? `\x1bO${c}` : `\x1b[${c}`)

const TOP_ROW: QuickKey[] = [
  { label: 'Esc', title: 'Escape', raw: '\x1b', key: 'Escape' },
  { label: 'Tab', title: 'Tab', raw: '\t', key: 'Tab' },
  { label: '⇧Tab', title: 'Shift+Tab', raw: '\x1b[Z' },
  { label: '^C', title: 'Ctrl+C', raw: '\x03', key: 'C-c' },
]
const ARROW_ROW: QuickKey[] = [
  { label: '←', title: 'Left', raw: arrow('D'), key: 'Left', repeat: true },
  { label: '↑', title: 'Up', raw: arrow('A'), key: 'Up', repeat: true },
  { label: '↓', title: 'Down', raw: arrow('B'), key: 'Down', repeat: true },
  { label: '→', title: 'Right', raw: arrow('C'), key: 'Right', repeat: true },
  { label: '⏎', title: 'Enter', raw: '\r', key: 'Enter' },
]

// Shell view only: it runs inside tmux, so these send the tmux prefix (Ctrl+B) and a window command.
const TAB_ROW: QuickKey[] = [
  { label: '‹ Tab', title: 'Previous tab', raw: '\x02p' },
  { label: 'Tab ›', title: 'Next tab', raw: '\x02n' },
  { label: '+ Tab', title: 'New tab', raw: '\x02c' },
  { label: 'Rename', title: 'Rename tab: type the name in the bottom line, then Enter', raw: '\x02,' },
]

const REPEAT_DELAY_MS = 380
const REPEAT_EVERY_MS = 75

// Strip OSC 10 / 11 dynamic color query/set sequences unsupported by ghostty-vt's no-allocator WASM build.
function createOscFilter() {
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
      // Check for incomplete prefix like "\x1b]" or "\x1b]1"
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
      // Find terminator BEL (\x07) or ST (\x1b\\)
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

export function Terminal(props: { sessionId?: string; mode?: 'session' | 'shell'; onDisconnected?: () => void }) {
  let host: HTMLDivElement | undefined
  let selectBody: HTMLPreElement | undefined
  let ws: WebSocket | null = null
  let term: GhosttyTerm | null = null
  let fitAddon: FitAddon | null = null
  let ro: ResizeObserver | null = null
  let gen = 0
  let repeatTimer: ReturnType<typeof setTimeout> | null = null

  const [selectText, setSelectText] = createSignal<string | null>(null)
  const [copied, setCopied] = createSignal('')

  function disconnect() {
    ro?.disconnect(); ro = null
    ws?.close(); ws = null
    term?.dispose(); term = null
    fitAddon = null
  }

  async function connect(targetUrl: string) {
    const myGen = ++gen
    disconnect()
    await ensureInit()
    if (myGen !== gen || !host) return

    term = new GhosttyTerm({
      fontSize: 13,
      fontFamily: "'SF Mono', Menlo, Consolas, ui-monospace, monospace",
      cursorBlink: true,
      scrollback: 5000,
      theme: { background: '#000000', foreground: '#e8edf5', cursor: '#4aba6a' },
    })
    fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(host)
    try { fitAddon.fit() } catch {}
    term.focus()

    const sendResize = () => {
      if (!fitAddon || ws?.readyState !== WebSocket.OPEN) return
      try {
        fitAddon.fit()
        const dims = fitAddon.proposeDimensions()
        if (dims && dims.cols > 0 && dims.rows > 0) {
          ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }))
        }
      } catch {}
    }

    const filterOsc = createOscFilter()
    ws = new WebSocket(wsUrl(targetUrl))
    ws.onopen = () => { sendResize(); term?.focus() }
    ws.onmessage = e => {
      if (typeof e.data !== 'string') return
      const cleaned = filterOsc(e.data)
      if (cleaned) term?.write(cleaned)
    }
    ws.onclose = (ev) => {
      if (myGen !== gen) return
      term?.write(`\r\n\x1b[90m[terminal disconnected${ev.reason ? `: ${ev.reason}` : ''}]\x1b[0m\r\n`)
      if (ev.reason === 'session not active') props.onDisconnected?.()
    }

    term.onData(data => { if (ws?.readyState === WebSocket.OPEN) ws.send(data) })
    term.onResize(({ cols, rows }) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }))
    })

    ro = new ResizeObserver(() => sendResize())
    ro.observe(host)
  }

  createEffect(() => {
    const mode = props.mode || 'session'
    setSelectText(null)
    if (mode === 'shell') {
      void connect('/api/shell')
      return
    }
    const sid = props.sessionId
    if (sid) void connect(`/api/terminal?session=${encodeURIComponent(sid)}`)
    else disconnect()
  })

  onMount(() => {
    const onResize = () => { try { fitAddon?.fit() } catch {} }
    window.addEventListener('resize', onResize)
    onCleanup(() => { gen++; stopRepeat(); window.removeEventListener('resize', onResize); disconnect() })
  })

  function sendQuick(q: QuickKey) {
    let appCursor = false
    try { appCursor = !!term?.getMode(1) } catch {}
    const raw = typeof q.raw === 'function' ? q.raw(appCursor) : q.raw
    if (ws?.readyState === WebSocket.OPEN) { ws.send(raw); return }
    if ((props.mode || 'session') === 'session' && props.sessionId && q.key) {
      void sendKeys(props.sessionId, [q.key]).catch(() => {})
    }
  }

  function stopRepeat() {
    if (repeatTimer) { clearTimeout(repeatTimer); repeatTimer = null }
  }

  // pointerdown (not click) so a tap fires at once, holding an arrow repeats, and the
  // button never takes focus: an open soft keyboard stays open and a closed one stays closed.
  function onKeyDown(q: QuickKey, e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    stopRepeat()
    sendQuick(q)
    if (q.repeat) {
      const tick = () => { sendQuick(q); repeatTimer = setTimeout(tick, REPEAT_EVERY_MS) }
      repeatTimer = setTimeout(tick, REPEAT_DELAY_MS)
    }
    if (e.pointerType === 'mouse') term?.focus()
  }

  // Keyboard activation of a focused button (Enter/Space) arrives as a click with detail 0.
  function onKeyClick(q: QuickKey, e: MouseEvent) {
    if (e.detail === 0) sendQuick(q)
  }

  function bufferText(): string {
    const buf = term?.buffer?.active
    if (!buf) return ''
    const lines: string[] = []
    for (let y = 0; y < buf.length; y++) {
      const line = buf.getLine(y)
      if (!line) continue
      const s = line.translateToString(true)
      if (line.isWrapped && lines.length) lines[lines.length - 1] += s
      else lines.push(s)
    }
    return lines.join('\n').replace(/\s+$/, '')
  }

  async function openSelect() {
    stopRepeat()
    let text = bufferText()
    // A tmux-attached terminal only holds the visible screen; ask the server for the pane's history too.
    if ((props.mode || 'session') === 'session' && props.sessionId) {
      try {
        const r = await fetchScreenText(props.sessionId)
        if (r.text?.trim()) text = r.text
      } catch {}
    }
    setCopied('')
    setSelectText(text.replace(/\n{3,}/g, '\n\n') || '(nothing on screen yet)')
    requestAnimationFrame(() => { if (selectBody) selectBody.scrollTop = selectBody.scrollHeight })
  }

  function closeSelect() {
    window.getSelection()?.removeAllRanges()
    setSelectText(null)
  }

  async function copyText(text: string, label: string) {
    let ok = false
    try { await navigator.clipboard.writeText(text); ok = true } catch {}
    if (!ok) {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'
      document.body.appendChild(ta)
      ta.select()
      ta.setSelectionRange(0, text.length)
      try { ok = document.execCommand('copy') } catch {}
      ta.remove()
    }
    setCopied(ok ? label : 'Copy failed')
    setTimeout(() => setCopied(''), 1600)
  }

  const keyButton = (q: QuickKey) => (
    <button
      type="button"
      class="btn term-key"
      classList={{ 'term-key-arrow': !!q.repeat }}
      title={q.title}
      aria-label={q.title}
      onPointerDown={e => onKeyDown(q, e)}
      onMouseDown={e => e.preventDefault()}
      onPointerUp={stopRepeat}
      onPointerCancel={stopRepeat}
      onPointerLeave={stopRepeat}
      onContextMenu={e => e.preventDefault()}
      onClick={e => onKeyClick(q, e)}
    >{q.label}</button>
  )

  return (
    <div class="terminal-wrap">
      <div class="terminal-stage">
        <div
          class="terminal-host"
          ref={host}
          onClick={() => term?.focus()}
          onKeyDown={e => e.stopPropagation()}
          onKeyPress={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
        />
        <Show when={selectText() !== null}>
          <div class="terminal-select" role="dialog" aria-label="Select terminal text">
            <div class="terminal-select-bar">
              <span class="terminal-select-hint">{copied() || 'Press and hold text to select it'}</span>
              <button type="button" class="btn" onClick={() => void copyText(selectText() || '', 'Copied all')}>Copy all</button>
            </div>
            <pre class="terminal-select-text" ref={selectBody}>{selectText()}</pre>
          </div>
        </Show>
      </div>
      <div class="terminal-keys">
        {TOP_ROW.map(keyButton)}
        <button
          type="button"
          class="btn term-key term-key-select"
          classList={{ active: selectText() !== null }}
          title="Select and copy text"
          onClick={() => (selectText() === null ? void openSelect() : closeSelect())}
        >{selectText() === null ? 'Select' : 'Done'}</button>
        {ARROW_ROW.map(keyButton)}
        <Show when={props.mode === 'shell'}>{TAB_ROW.map(keyButton)}</Show>
      </div>
    </div>
  )
}
