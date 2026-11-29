import { createEffect, onCleanup, onMount } from 'solid-js'
import { FitAddon, Terminal as GhosttyTerm, init } from 'ghostty-web'
import { sendKeys } from '../api'
import { wsUrl } from '../lib/path'

let wasmReady: Promise<void> | null = null
function ensureInit() {
  if (!wasmReady) wasmReady = init()
  return wasmReady
}

export function Terminal(props: { sessionId?: string; mode?: 'session' | 'shell'; onDisconnected?: () => void }) {
  let host: HTMLDivElement | undefined
  let ws: WebSocket | null = null
  let term: GhosttyTerm | null = null
  let fitAddon: FitAddon | null = null
  let ro: ResizeObserver | null = null
  let gen = 0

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

    ws = new WebSocket(wsUrl(targetUrl))
    ws.onopen = () => { sendResize(); term?.focus() }
    ws.onmessage = e => { if (typeof e.data === 'string') term?.write(e.data) }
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
    onCleanup(() => { gen++; window.removeEventListener('resize', onResize); disconnect() })
  })

  const quick = [
    { label: 'Ctrl+C', key: 'C-c', raw: '\x03' },
    { label: 'Esc', key: 'Escape', raw: '\x1b' },
    { label: 'Tab', key: 'Tab', raw: '\t' },
    { label: '↑', key: 'Up', raw: '\x1b[A' },
    { label: '↓', key: 'Down', raw: '\x1b[B' },
    { label: 'Enter', key: 'Enter', raw: '\r' },
  ]

  function pressQuick(q: typeof quick[number]) {
    if ((props.mode || 'session') === 'shell') {
      if (ws?.readyState === WebSocket.OPEN) ws.send(q.raw)
    } else if (props.sessionId) {
      void sendKeys(props.sessionId, [q.key]).catch(() => {})
    }
    term?.focus()
  }

  return (
    <div class="terminal-wrap">
      <div
        class="terminal-host"
        ref={host}
        onClick={() => term?.focus()}
        onKeyDown={e => e.stopPropagation()}
        onKeyPress={e => e.stopPropagation()}
        onKeyUp={e => e.stopPropagation()}
      />
      <div class="terminal-keys">
        {quick.map(q => (
          <button class="btn" onClick={() => pressQuick(q)}>{q.label}</button>
        ))}
      </div>
    </div>
  )
}
