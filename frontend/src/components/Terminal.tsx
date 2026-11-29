import { createEffect, onCleanup, onMount } from 'solid-js'
import { FitAddon, Terminal as GhosttyTerm, init } from 'ghostty-web'
import { sendKeys } from '../api'
import { wsUrl } from '../lib/path'

let wasmReady: Promise<void> | null = null
function ensureInit() {
  if (!wasmReady) wasmReady = init()
  return wasmReady
}

export function Terminal(props: { sessionId: string; onDisconnected?: () => void }) {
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

  async function connect(sid: string) {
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

    ws = new WebSocket(wsUrl(`/api/terminal?session=${encodeURIComponent(sid)}`))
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
    const sid = props.sessionId
    if (sid) void connect(sid)
    else disconnect()
  })

  onMount(() => {
    const onResize = () => { try { fitAddon?.fit() } catch {} }
    window.addEventListener('resize', onResize)
    onCleanup(() => { gen++; window.removeEventListener('resize', onResize); disconnect() })
  })

  const quick = [
    { label: 'Ctrl+C', key: 'C-c' },
    { label: 'Esc', key: 'Escape' },
    { label: 'Tab', key: 'Tab' },
    { label: '↑', key: 'Up' },
    { label: '↓', key: 'Down' },
    { label: 'Enter', key: 'Enter' },
  ]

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
          <button class="btn" onClick={() => { void sendKeys(props.sessionId, [q.key]).catch(() => {}); term?.focus() }}>{q.label}</button>
        ))}
      </div>
    </div>
  )
}
