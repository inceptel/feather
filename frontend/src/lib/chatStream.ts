import { apiUrl } from './path'
import type { ChatMessage } from '../api'

export type StreamStatus = 'connected' | 'reconnecting'

export interface SessionStreamCallbacks {
  onMessage: (msg: ChatMessage, cursor: number) => void
  onTurnEnd: (cursor: number) => void
  onAgentEvent?: (ev: any) => void
  onAutopilot?: (ap: any) => void
  onFrontUpdated?: () => void
  onStatus?: (status: StreamStatus) => void
  onReconnected?: () => void
  onJoined?: (cursor: number) => void
  onResync?: () => void
}

const HEARTBEAT_WATCHDOG_MS = 22_000
const MAX_BACKOFF_MS = 5_000

// Resilient SSE subscriber:
// - 22s heartbeat watchdog detects silently dead mobile TCP sockets
// - Fast exponential backoff (300ms -> 5s cap) tracking the latest byte cursor
// - reconnectNow() cancels any backoff timer and reconnects immediately on WiFi return / iOS wake
// - Generation guard prevents stale sockets from leaking events after close
export function subscribeSessionStream(
  sessionId: string,
  initialCursor: number | null,
  cb: SessionStreamCallbacks,
): { close: () => void; setCursor: (cursor: number) => void; reconnectNow: () => void; pause: () => void } {
  let closed = false
  let es: EventSource | null = null
  let watchdog: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let attempt = 0
  let everConnected = false
  let cursor: number | null = initialCursor
  let gen = 0

  function clearTimers() {
    if (watchdog) { clearTimeout(watchdog); watchdog = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
  }

  function armWatchdog(myGen: number) {
    if (watchdog) clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      if (closed || myGen !== gen) return
      scheduleReconnect('watchdog')
    }, HEARTBEAT_WATCHDOG_MS)
  }

  function closeSocket() {
    if (es) { try { es.close() } catch {} es = null }
  }

  function scheduleReconnect(_reason: string) {
    if (closed) return
    gen++
    closeSocket()
    clearTimers()
    cb.onStatus?.('reconnecting')
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const delay = Math.min(MAX_BACKOFF_MS, 300 * (2 ** Math.min(attempt, 4))) + Math.floor(Math.random() * 150)
    attempt++
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!closed) connect()
    }, delay)
  }

  function parseCursor(e: MessageEvent): number {
    const id = parseInt(String(e.lastEventId || ''), 10)
    if (Number.isFinite(id) && id >= 0) {
      cursor = cursor === null ? id : Math.max(cursor, id)
      return id
    }
    return cursor ?? 0
  }

  function connect() {
    if (closed) return
    const myGen = ++gen
    closeSocket()
    clearTimers()
    const qs = cursor !== null ? `?view=chat&lastEventId=${cursor}` : '?view=chat'
    const url = apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/stream${qs}`)
    const sock = new EventSource(url)
    es = sock
    armWatchdog(myGen)

    sock.addEventListener('connected', (event: MessageEvent) => {
      if (closed || myGen !== gen) return
      const wasReconnect = everConnected
      everConnected = true
      attempt = 0
      armWatchdog(myGen)
      cb.onStatus?.('connected')
      if (event.data) {
        try {
          const at = JSON.parse(event.data).cursor
          if (Number.isSafeInteger(at) && at >= 0) cb.onJoined?.(at)
        } catch (error) { console.warn('[stream] invalid initial position:', error) }
      }
      if (wasReconnect) cb.onReconnected?.()
    })

    sock.addEventListener('heartbeat', () => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
    })

    sock.addEventListener('resync', () => {
      if (closed || myGen !== gen) return
      cursor = null
      cb.onResync?.()
    })

    sock.addEventListener('message', (e: MessageEvent) => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
      try {
        const msg = JSON.parse(e.data)
        cb.onMessage(msg, parseCursor(e))
      } catch (err) { console.warn('[stream] invalid message payload:', err) }
    })

    sock.addEventListener('turn_end', (e: MessageEvent) => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
      cb.onTurnEnd(parseCursor(e))
    })

    sock.addEventListener('agent_event', (e: MessageEvent) => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
      try { cb.onAgentEvent?.(JSON.parse(e.data)) } catch (err) { console.warn('[stream] invalid agent_event:', err) }
    })

    sock.addEventListener('autopilot', (e: MessageEvent) => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
      try { cb.onAutopilot?.(JSON.parse(e.data)) } catch (err) { console.warn('[stream] invalid autopilot event:', err) }
    })

    sock.addEventListener('front_updated', () => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
      cb.onFrontUpdated?.()
    })

    sock.onerror = () => {
      if (closed || myGen !== gen) return
      scheduleReconnect('onerror')
    }
  }

  connect()

  return {
    setCursor(next: number) {
      if (Number.isFinite(next) && next >= 0) cursor = cursor === null ? next : Math.max(cursor, next)
    },
    reconnectNow() {
      if (closed) return
      attempt = 0
      clearTimers()
      closeSocket()
      connect()
    },
    pause() {
      if (closed) return
      gen++
      clearTimers()
      closeSocket()
      cb.onStatus?.('reconnecting')
    },
    close() {
      closed = true
      gen++
      clearTimers()
      closeSocket()
    },
  }
}
