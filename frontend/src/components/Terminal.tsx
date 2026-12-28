import { attachSwipe, createScroller, scrollKind } from '../lib/terminalScroll'
import { TerminalKeys } from './TerminalKeys'
import { Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { FitAddon, Terminal as GhosttyTerm, init } from 'ghostty-web'
import { fetchScreenText, fetchShellScreenText, sendKeys } from '../api'
import { wsUrl } from '../lib/path'
import {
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

export function Terminal(props: { sessionId?: string; mode?: 'session' | 'shell'; agent?: string; onDisconnected?: () => void }) {
  let host: HTMLDivElement | undefined
  let selectBody: HTMLPreElement | undefined
  let pasteInput: HTMLTextAreaElement | undefined
  let ws: WebSocket | null = null
  let term: GhosttyTerm | null = null
  let fitAddon: FitAddon | null = null
  let ro: ResizeObserver | null = null
  let gen = 0
  let overlay = 0
  let scroller: ReturnType<typeof createScroller> | null = null
  const [connected, setConnected] = createSignal(false)
  const [hasOutput, setHasOutput] = createSignal(false)
  const [statusText, setStatusText] = createSignal('Connecting to terminal…')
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
    setConnected(false)
    scroller = null
    pendingTermSelection = ''
    overlay++
    stopRepeat()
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
    setHasOutput(false)
    setStatusText('Connecting to terminal…')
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
    term.attachCustomWheelEventHandler(e => {
      if (e.ctrlKey) return false
      const unit = e.deltaMode === 1 ? rowHeight() : e.deltaMode === 2 ? host!.clientHeight : 1
      scrollBy(-e.deltaY * unit)
      return true
    })
    // On a phone, wait for a tap: focusing raises the keyboard over the output.
    const typing = !matchMedia('(pointer:coarse)').matches
    if (typing) term.focus()
    else {
      const drop = () => { if (host?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur() }
      drop(); setTimeout(drop) // opening focuses twice, now and on the next tick
    }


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
    ws.onopen = () => { if (myGen === gen) { setConnected(true); setStatusText(''); sendResize(); if (typing) term?.focus() } }
    ws.onmessage = e => {
      if (myGen !== gen || typeof e.data !== 'string') return
      const cleaned = filterOsc(e.data)
      if (cleaned) { setHasOutput(true); term?.write(cleaned) }
    }
    ws.onclose = (ev) => {
      if (myGen !== gen) return
      setConnected(false)
      if (!hasOutput()) setStatusText(`Terminal disconnected${ev.reason ? `: ${ev.reason}` : ''}`)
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
    const detach = attachSwipe(host!, scrollBy, () => scroller?.reset(), () => ['wheel', 'shell'].includes(scroller?.kind || ''))
    window.addEventListener('resize', onResize)
    onCleanup(() => {
      gen++
      detach()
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
      void sendKeys(props.sessionId, [q.key]).catch(() => showToast('Could not send key'))
    }
  }

  const rowHeight = () => (host?.clientHeight || 0) / (term?.rows || 1) || 16

  function scrollBy(px: number) {
    const kind = scrollKind(props.agent, props.mode || 'session')
    if (scroller?.kind !== kind) {
      scroller = createScroller(kind, {
        send: keys => { if (ws?.readyState === WebSocket.OPEN) ws.send(keys) },
        openHistory: () => { if (selectText() === null) void openSelect() },
        screen: () => ({ cols: term?.cols || 80, rows: term?.rows || 24, rowHeight: rowHeight() }),
      })
    }
    scroller.move(px)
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
    const request = ++overlay
    let text = bufferText()
    // A tmux-attached terminal only holds the visible screen; ask the server for the pane's history too.
    const mode = props.mode || 'session'
    if (mode === 'session' && props.sessionId) {
      try {
        const r = await fetchScreenText(props.sessionId)
        if (r.text?.trim()) text = r.text
      } catch { console.warn('[terminal] could not fetch history, using the visible buffer') }
    } else if (mode === 'shell') {
      try {
        const r = await fetchShellScreenText()
        if (r.text?.trim()) text = r.text
      } catch { console.warn('[terminal] could not fetch shell history, using the visible buffer') }
    }
    if (request !== overlay) return
    setCopied('')
    setSelectedText('')
    setSelectText(text.replace(/\n{3,}/g, '\n\n') || '(nothing on screen yet)')
    requestAnimationFrame(() => { if (selectBody) selectBody.scrollTop = selectBody.scrollHeight })
  }

  function closeSelect() {
    overlay++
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
    const request = ++overlay
    const res = await readClipboardText(navigator.clipboard)
    if (request !== overlay) return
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
        <Show when={!connected() && !hasOutput() && statusText()}>
          <div class="terminal-status" role="status">{statusText()}</div>
        </Show>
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
      <TerminalKeys connected={connected()} codex={props.agent==='codex'} shell={props.mode==='shell'}
        selecting={selectText()!==null} pasting={pasteOpen()} onKeyDown={onKeyDown} onKeyClick={onKeyClick}
        stopRepeat={stopRepeat} copy={handleCopyButton} paste={handlePasteButton} rememberSelection={()=>{
          pendingTermSelection = term?.hasSelection() ? term.getSelection() : ''
        }}/>
    </div>
  )
}
