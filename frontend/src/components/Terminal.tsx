import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { FitAddon, Terminal as GhosttyTerm, init } from 'ghostty-web'
import { fetchScreenText, fetchShellScreenText, sendKeys } from '../api'
import { wsUrl } from '../lib/path'
import {
  ARROW_ROW,
  TAB_ROW,
  TOP_ROW,
  createOscFilter,
  extractSelectionIn,
  formatTerminalPaste,
  readClipboardText,
  writeClipboardText,
  type QuickKey,
} from '../lib/terminalClipboard'
import { TerminalOverlays } from './TerminalOverlays'

let wasmReady: Promise<void> | null = null
function ensureInit() {
  if (!wasmReady) wasmReady = init()
  return wasmReady
}

const REPEAT_DELAY_MS = 380
const REPEAT_EVERY_MS = 75

export function Terminal(props: { sessionId?: string; mode?: 'session' | 'shell'; onDisconnected?: () => void }) {
  let host: HTMLDivElement | undefined
  let selectBody: HTMLPreElement | undefined
  let pasteInput: HTMLTextAreaElement | undefined
  let ws: WebSocket | null = null
  let term: GhosttyTerm | null = null
  let fitAddon: FitAddon | null = null
  let ro: ResizeObserver | null = null
  let gen = 0
  let repeatTimer: ReturnType<typeof setTimeout> | null = null
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let copiedTimer: ReturnType<typeof setTimeout> | null = null
  let lastNativePasteAt = 0
  let pendingTermSelection = ''

  const [selectText, setSelectText] = createSignal<string | null>(null)
  const [selectedText, setSelectedText] = createSignal('')
  const [copied, setCopied] = createSignal('')
  const [pasteOpen, setPasteOpen] = createSignal(false)
  const [pasteDraft, setPasteDraft] = createSignal('')
  const [pasteHint, setPasteHint] = createSignal('')
  const [toast, setToast] = createSignal('')

  function showToast(msg: string) {
    setToast(msg)
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { setToast(''); toastTimer = null }, 1600)
  }

  function showCopied(msg: string) {
    setCopied(msg)
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { setCopied(''); copiedTimer = null }, 1600)
  }

  function disconnect() {
    ro?.disconnect(); ro = null
    ws?.close(); ws = null
    term?.dispose(); term = null
    fitAddon = null
  }

  function sendPaste(text: string): boolean {
    if (!text) return false
    if (ws?.readyState !== WebSocket.OPEN) {
      showToast('Terminal disconnected')
      return false
    }
    let bracketed = false
    try { bracketed = !!term?.getMode(2004) } catch {}
    const payload = formatTerminalPaste(text, bracketed)
    if (!payload) return false
    ws.send(payload)
    return true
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
    closeSelect()
    closePaste()
    if (mode === 'shell') {
      void connect('/api/shell')
      return
    }
    const sid = props.sessionId
    if (sid) void connect(`/api/terminal?session=${encodeURIComponent(sid)}`)
    else disconnect()
  })

  createEffect(() => {
    if (selectText() === null) { setSelectedText(''); return }
    const syncSelection = () => setSelectedText(extractSelectionIn(selectBody, window.getSelection()))
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); closeSelect() } }
    document.addEventListener('selectionchange', syncSelection)
    window.addEventListener('keydown', onKey)
    onCleanup(() => {
      document.removeEventListener('selectionchange', syncSelection)
      window.removeEventListener('keydown', onKey)
    })
  })

  onMount(() => {
    const onResize = () => { try { fitAddon?.fit() } catch {} }
    // Capture native paste events on the terminal host (desktop Cmd/Ctrl+V and mobile IME paste)
    // so they always normalize CRLF and honor bracketed paste mode.
    const onHostPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain') || e.clipboardData?.getData('text') || ''
      if (!text) return
      e.preventDefault()
      e.stopPropagation()
      lastNativePasteAt = Date.now()
      if (sendPaste(text)) showToast('Pasted')
    }
    const onHostBeforeInput = (e: InputEvent) => {
      if (e.inputType !== 'insertFromPaste') return
      if (Date.now() - lastNativePasteAt < 80) return
      const text = e.dataTransfer?.getData('text/plain') || e.data || ''
      if (!text) return
      e.preventDefault()
      e.stopPropagation()
      if (sendPaste(text)) showToast('Pasted')
    }
    host?.addEventListener('paste', onHostPaste, true)
    host?.addEventListener('beforeinput', onHostBeforeInput as EventListener, true)
    window.addEventListener('resize', onResize)
    onCleanup(() => {
      gen++
      stopRepeat()
      if (toastTimer) clearTimeout(toastTimer)
      if (copiedTimer) clearTimeout(copiedTimer)
      host?.removeEventListener('paste', onHostPaste, true)
      host?.removeEventListener('beforeinput', onHostBeforeInput as EventListener, true)
      window.removeEventListener('resize', onResize)
      disconnect()
    })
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
    closePaste()
    let text = bufferText()
    // A tmux-attached terminal only holds the visible screen; ask the server for the pane's history too.
    const mode = props.mode || 'session'
    if (mode === 'session' && props.sessionId) {
      try {
        const r = await fetchScreenText(props.sessionId)
        if (r.text?.trim()) text = r.text
      } catch {}
    } else if (mode === 'shell') {
      try {
        const r = await fetchShellScreenText()
        if (r.text?.trim()) text = r.text
      } catch {}
    }
    setCopied('')
    setSelectedText('')
    setSelectText(text.replace(/\n{3,}/g, '\n\n') || '(nothing on screen yet)')
    requestAnimationFrame(() => { if (selectBody) selectBody.scrollTop = selectBody.scrollHeight })
  }

  function closeSelect() {
    window.getSelection()?.removeAllRanges()
    setSelectedText('')
    setSelectText(null)
  }

  async function handleCopyButton() {
    if (selectText() !== null) { closeSelect(); return }
    let directSel = ''
    try { if (term?.hasSelection()) directSel = term.getSelection() } catch {}
    if (!directSel) directSel = pendingTermSelection
    pendingTermSelection = ''
    if (directSel) {
      const ok = await writeClipboardText(directSel, navigator.clipboard)
      showToast(ok ? 'Copied selection' : 'Copy failed')
      return
    }
    await openSelect()
  }

  async function copySelected() {
    const text = extractSelectionIn(selectBody, window.getSelection()) || selectedText()
    if (!text) return
    const ok = await writeClipboardText(text, navigator.clipboard)
    showCopied(ok ? 'Copied selection' : 'Copy failed')
  }

  async function copyAll() {
    const text = selectText() || ''
    if (!text) return
    const ok = await writeClipboardText(text, navigator.clipboard)
    showCopied(ok ? 'Copied all' : 'Copy failed')
  }

  function openPaste(hint = 'Tap and hold below to paste') {
    stopRepeat()
    closeSelect()
    setPasteHint(hint)
    setPasteOpen(true)
    requestAnimationFrame(() => pasteInput?.focus())
  }

  function closePaste() {
    setPasteOpen(false)
    setPasteDraft('')
    setPasteHint('')
  }

  // Must run from `onClick` (not pointerdown) so iOS Safari grants clipboard user activation.
  async function handlePasteButton() {
    stopRepeat()
    if (pasteOpen()) { closePaste(); return }
    closeSelect()
    const res = await readClipboardText(navigator.clipboard)
    if (res.ok) {
      if (sendPaste(res.text)) showToast('Pasted')
      return
    }
    openPaste(res.reason === 'empty' ? 'Clipboard is empty — paste or type here' : 'Tap and hold below to paste')
  }

  function submitPasteDraft() {
    const text = pasteDraft()
    if (!text) return
    if (sendPaste(text)) {
      closePaste()
      showToast('Pasted')
    }
  }

  const keyButton = (q: QuickKey) => (
    <button
      type="button"
      class="btn term-key"
      classList={{ 'term-key-arrow': !!q.repeat, 'term-key-wide': !!q.wide }}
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
        <TerminalOverlays
          toast={toast()}
          selectText={selectText()}
          selectedText={selectedText()}
          copied={copied()}
          onSelectBodyRef={el => { selectBody = el }}
          onCopySelected={() => void copySelected()}
          onCopyAll={() => void copyAll()}
          onCloseSelect={closeSelect}
          pasteOpen={pasteOpen()}
          pasteDraft={pasteDraft()}
          pasteHint={pasteHint()}
          onPasteInputRef={el => { pasteInput = el }}
          onPasteDraftChange={setPasteDraft}
          onSubmitPaste={submitPasteDraft}
          onClosePaste={closePaste}
        />
      </div>
      <div class="terminal-keys">
        {TOP_ROW.map(keyButton)}
        <button
          type="button"
          class="btn term-key term-key-select"
          classList={{ active: selectText() !== null }}
          title="Select and copy text"
          aria-label="Select and copy text"
          onPointerDown={() => {
            try { pendingTermSelection = term?.hasSelection() ? term.getSelection() : '' } catch { pendingTermSelection = '' }
          }}
          onClick={() => void handleCopyButton()}
        >{selectText() === null ? 'Copy' : 'Done'}</button>
        <button
          type="button"
          class="btn term-key term-key-paste"
          classList={{ active: pasteOpen() }}
          title="Paste from clipboard"
          aria-label="Paste from clipboard"
          onClick={() => void handlePasteButton()}
        >{pasteOpen() ? 'Done' : 'Paste'}</button>
        {ARROW_ROW.map(keyButton)}
        <Show when={props.mode === 'shell'}>
          <div class="terminal-keys-tabs">{TAB_ROW.map(keyButton)}</div>
        </Show>
      </div>
    </div>
  )
}
