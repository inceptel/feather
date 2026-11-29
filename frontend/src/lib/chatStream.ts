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
}

const HEARTBEAT_WATCHDOG_MS = 40_000
const MAX_BACKOFF_MS = 15_000

// Resilient SSE subscriber:
// - 40s heartbeat watchdog detects silently dead mobile TCP sockets
// - Exponential backoff reconnect tracking the latest byte cursor
// - Generation guard prevents stale sockets from leaking events after close
export function subscribeSessionStream(
  sessionId: string,
  initialCursor: number | null,
  cb: SessionStreamCallbacks,
): { close: () => void; setCursor: (cursor: number) => void } {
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
    const delay = Math.min(MAX_BACKOFF_MS, 500 * (2 ** Math.min(attempt, 5))) + Math.floor(Math.random() * 250)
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
    const qs = cursor !== null ? `?lastEventId=${cursor}` : ''
    const url = apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/stream${qs}`)
    const sock = new EventSource(url)
    es = sock
    armWatchdog(myGen)

    sock.addEventListener('connected', () => {
      if (closed || myGen !== gen) return
      const wasReconnect = everConnected
      everConnected = true
      attempt = 0
      armWatchdog(myGen)
      cb.onStatus?.('connected')
      if (wasReconnect) cb.onReconnected?.()
    })

    sock.addEventListener('heartbeat', () => {
      if (closed || myGen !== gen) return
      armWatchdog(myGen)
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
    close() {
      closed = true
      gen++
      clearTimers()
      closeSocket()
    },
  }
}
