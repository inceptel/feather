import { onCleanup, onMount } from 'solid-js'
import { sendKeys } from '../api'
import { wsUrl } from '../lib/path'

export function Terminal(props: { sessionId: string }) {
  let host: HTMLDivElement | undefined
  let ws: WebSocket | null = null
  let term: any = null

  onMount(async () => {
    const ghostty = await import('ghostty-web')
    await ghostty.init()
    if (!host) return
    term = new ghostty.Terminal({ fontSize: 13, theme: { background: '#000000', foreground: '#e8edf5' } })
    term.open(host)

    const fit = () => {
      if (!host || !term) return
      const cols = Math.max(40, Math.floor(host.clientWidth / 8))
      const rows = Math.max(12, Math.floor(host.clientHeight / 17))
      term.resize(cols, rows)
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }))
    }

    ws = new WebSocket(wsUrl(`/api/terminal?session=${encodeURIComponent(props.sessionId)}`))
    ws.onopen = fit
    ws.onmessage = e => term?.write(typeof e.data === 'string' ? e.data : '')
    ws.onclose = () => term?.write('\r\n\x1b[90m[terminal disconnected]\x1b[0m\r\n')
    term.onData((data: string) => { if (ws?.readyState === WebSocket.OPEN) ws.send(data) })

    const ro = new ResizeObserver(fit)
    ro.observe(host)
    onCleanup(() => { ro.disconnect(); ws?.close(); term?.dispose?.() })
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
      <div class="terminal-host" ref={host} />
      <div class="terminal-keys">
        {quick.map(q => (
          <button class="btn" onClick={() => void sendKeys(props.sessionId, [q.key])}>{q.label}</button>
        ))}
      </div>
    </div>
  )
}
