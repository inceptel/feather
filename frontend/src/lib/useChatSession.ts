import { chatSnapshotCache } from './chatCache'
import { batch, createEffect, createSignal, onCleanup, untrack, type Accessor } from 'solid-js'
import { fetchMessages, sendMessage, type ChatMessage, type MessagesResponse } from '../api'
import { mergeSnapshotWithPending, mergeChatPage, prependHistory, reconcileIncomingMessage } from './delivery'
import { subscribeSessionStream, type StreamStatus } from './chatStream'
import { toolIntentTransition } from './toolIntentStatus'
import { parseReplies } from './questionReplies'

export type HistoryStatus = 'loading' | 'ready' | 'refreshing' | 'error'

export function createChatSession(opts: {
  currentChatId: Accessor<string | null>
  onFrontUpdated: () => void
  onSessionsChanged: () => void
  onResetMenu?: () => void
  onStreamStatus?: (status: StreamStatus) => void
}) {
  const [showingCached,setShowingCached] = createSignal(false)
  const [messages, setMessages] = createSignal<ChatMessage[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [olderFailed, setOlderFailed] = createSignal(false)
  const [historyStatus, setHistoryStatus] = createSignal<HistoryStatus>('loading')
  const [liveStream, setLiveStream] = createSignal('')
  const [working, setWorking] = createSignal(false)
  const [activeIntent, setActiveIntent] = createSignal<string | null>(null)
  const [streamStatus, setStreamStatus] = createSignal<StreamStatus>('connected')
  // Keep optimistic sends in memory across chat switches. Only confirmed
  // messages belong in the persisted snapshot.
  const pending = new Map<string, ChatMessage[]>()
  function remember(id: string, rows: ChatMessage[]) {
    const waiting = rows.filter(m => m.delivery === 'sent')
    if (waiting.length) pending.set(id, waiting)
    else pending.delete(id)
  }
  let reload: () => void = () => {}
  let loadMore: () => void = () => {}
  let reconnectNow: () => void = () => {}
  let pauseStream: () => void = () => {}

  // Each selection owns its stream, requests and retries. Tab changes within
  // a session retain its messages. A different chat never inherits them.
  createEffect(() => {
    const id = opts.currentChatId()
    opts.onResetMenu?.()
    const cached = id ? chatSnapshotCache.get(id) : undefined
    setShowingCached(!!cached)
    setMessages(mergeSnapshotWithPending(cached?.messages ?? [], id ? pending.get(id) ?? [] : []))
    setHasMore(false)
    setLoadingMore(false)
    setOlderFailed(false)
    setHistoryStatus('loading')
    setLiveStream('')
    clearWorking()
    setStreamStatus('connected')
    if (!id) return

    let closed = false
    let ready = false
    let cursor = 0
    let olderCursor: number | undefined
    let before = 0
    let failures = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    let waking: ReturnType<typeof setTimeout> | undefined
    let latest: AbortController | undefined
    let older: AbortController | undefined
    let confirmedCursor = 0
    let joinedAt = 0
    let liveRevision = 0

    function saveSnapshot() {
      if (!ready || !id) return
      const rows = messages().filter(m => m.delivery !== 'sent').slice(-120)
      chatSnapshotCache.set(id, { messages: rows, cursor, hasMore: hasMore() || before > rows.length, nextBefore: before, cachedAt: Date.now() })
    }

    // Display live messages even if history is offline. The position travels
    // with the row until a snapshot covers it, without a second event buffer.
    const sub = subscribeSessionStream(id, null, {
      onMessage(msg, at) {
        if (closed || (at > 0 && at <= cursor)) return
        cursor = Math.max(cursor, at)
        before++
        batch(() => {
          setLiveStream('')
          setMessages(prev => reconcileIncomingMessage(prev, { ...msg, streamCursor: at }))
          const next = toolIntentTransition({ status: activeIntent() || '', working: working() }, msg)
          setWorking(next.working)
          setActiveIntent(next.status || null)
        })
      },
      onTurnEnd(at) {
        if (closed || (at > 0 && at <= cursor)) return
        cursor = Math.max(cursor, at)
        clearWorking()
      },
      onAgentEvent(ev) {
        liveRevision++
        if (ev.type === 'assistant_snapshot' && typeof ev.text === 'string') { setLiveStream(ev.text); setWorking(true) }
        else if (ev.type === 'assistant_end' || ev.type === 'agent_end') { setLiveStream(''); clearWorking() }
      },
      onFrontUpdated: opts.onFrontUpdated,
      onAutopilot: opts.onSessionsChanged,
      onStatus(status) { setStreamStatus(status); opts.onStreamStatus?.(status) },
      onJoined(at) {
        joinedAt = at
        if (ready && !latest && at > confirmedCursor) void refresh()
      },
      onReconnected() {
        opts.onSessionsChanged()
        if (!latest && (!ready || failures)) void refresh()
      },
      onResync() { joinedAt = confirmedCursor = cursor = 0; void refresh() },
    })

    function setPageBoundary(page: MessagesResponse, count = page.nextBefore) {
      olderCursor = page.olderCursor
      before = count
      setHasMore(page.hasMore)
      setOlderFailed(false)
    }

    async function earlier() {
      if (closed || !ready || older || latest || !hasMore()) return false
      const request = older = new AbortController()
      setLoadingMore(true)
      try {
        const res = await fetchMessages(id!, request.signal, {
          limit: 120, before: olderCursor === undefined ? before : 0, end: olderCursor,
        })
        if (request.signal.aborted) return false
        const rows = res.messages.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m)
        batch(() => {
          setMessages(prev => prependHistory(rows, prev))
          setPageBoundary(res, before + rows.length)
        })
        return true
      } catch (error) {
        if (!request.signal.aborted) {
          console.warn('[chat] earlier history unavailable:', error)
          setOlderFailed(true)
        }
        return false
      } finally {
        if (older === request) { older = undefined; setLoadingMore(false) }
      }
    }

    async function refresh() {
      if (closed) return
      clearTimeout(retry)
      latest?.abort()
      older?.abort()
      older = undefined
      setLoadingMore(false)
      const request = latest = new AbortController()
      const wasReady = ready
      const revision = liveRevision
      setHistoryStatus(ready ? 'refreshing' : 'loading')
      try {
        const res = await fetchMessages(id!, request.signal)
        if (request.signal.aborted) return
        const prev = messages()
        if (res.cursor < confirmedCursor || (!res.messages.length && prev.some(m => m.delivery !== 'sent' && !m.streamCursor))) {
          throw new Error('Stale or empty response for an existing conversation')
        }
        if (wasReady && res.cursor === confirmedCursor && res.cursor >= joinedAt) {
          // Keep the scroll position, open tools and earlier pages on a quiet return.
          failures = 0
          setHistoryStatus('ready')
          return
        }
        const later = prev.filter(m => m.streamCursor !== undefined && (!m.streamCursor || m.streamCursor > res.cursor))
        const merged = mergeChatPage(prev, res.messages, ready && res.hasMore, later)
        const newer = cursor > res.cursor || revision !== liveRevision
        confirmedCursor = res.cursor
        cursor = Math.max(cursor, res.cursor)
        sub.setCursor(cursor)
        ready = true
        failures = 0
        batch(() => {
          if (!merged.keptOlder) setPageBoundary(res, res.nextBefore + later.length)
          setMessages(merged.messages)
          setShowingCached(false)
          saveSnapshot()
          if (!newer) {
            // On wake, history can finish the turn before the stream replays
            // it. Those events will be skipped because the cursor moved on.
            if (res.working === false) setLiveStream('')
            setWorking(!!res.working || merged.messages.some(m => m.delivery === 'sent'))
            setActiveIntent(res.activeToolIntent || null)
          }
          setHistoryStatus('ready')
        })
      } catch (error) {
        if (request.signal.aborted) return
        if (!failures) console.warn('[chat] history unavailable, retrying:', error)
        setHistoryStatus('error')
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5))
        retry = setTimeout(() => { if (!document.hidden) void refresh() }, delay)
        return
      } finally {
        if (latest === request) latest = undefined
      }

      // The response may already be in flight when the stream first connects.
      if (confirmedCursor < joinedAt) {
        joinedAt = 0
        void refresh()
        return
      }
      // Render the first page before searching through a long tool-only tail.
      // An optional older page must never block or invalidate the current one.
      if (wasReady) return
      for (let pages = 0; pages < 3 && hasMore(); pages++) {
        // A queued answer can follow a long run of tool events while another
        // question is still open on the previous page.
        if (messages().some(m => m.role === 'user' && m.content.some(b =>
          b.type === 'text' && b.text?.trim() && !parseReplies(b.text)))) break
        if (!await earlier()) break
      }
    }

    function wake() {
      if (document.hidden || closed) return
      clearTimeout(waking)
      waking = setTimeout(() => {
        if (closed || document.hidden) return
        sub.reconnectNow()
        void refresh()
      }, 100)
    }
    const restored = (event: PageTransitionEvent) => { if (event.persisted) wake() }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', restored)
    window.addEventListener('online', wake)
    reload = () => { void refresh() }
    loadMore = () => { void earlier() }
    // The page monitor and the listeners above can both notice a return. They share one timer.
    reconnectNow = wake
    pauseStream = () => sub.pause()
    untrack(reload)
    onCleanup(() => {
      remember(id, messages())
      if (cursor > confirmedCursor) saveSnapshot()
      closed = true
      reload = loadMore = reconnectNow = pauseStream = () => {}
      clearTimeout(waking)
      clearTimeout(retry)
      latest?.abort()
      older?.abort()
      sub.close()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', restored)
      window.removeEventListener('online', wake)
    })
  })

  async function handleSend(targetId: string, text: string, messageId: string) {
    if (!targetId) return
    const tempId = messageId.startsWith('quick-') ? 'opt-'+messageId : `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const alreadyWorking = working()
    if (opts.currentChatId() === targetId) {
      setMessages(prev => [...prev, { uuid: tempId, role: 'user', timestamp: new Date().toISOString(), content: [{ type: 'text', text }], delivery: 'sent' }])
      setWorking(true)
    }
    try {
      const receipt = await sendMessage(targetId, text, messageId)
      if (!receipt?.ok) throw new Error('Send not confirmed. Retry to check delivery.')
    } catch (err) {
      remember(targetId, (pending.get(targetId) ?? []).filter(m => m.uuid !== tempId))
      if (opts.currentChatId() === targetId) {
        setMessages(prev => prev.filter(m => m.uuid !== tempId))
        if (!alreadyWorking) setWorking(false)
      }
      throw err
    }
  }

  function clearWorking() {
    setWorking(false)
    setActiveIntent(null)
  }

  return {
    showingCached, messages, hasMore, loadingMore, olderFailed, historyStatus, liveStream, working, activeIntent, streamStatus,
    handleSend, handleLoadMore: () => loadMore(), reload: () => reload(), clearWorking,
    reconnectNow: () => reconnectNow(), pauseStream: () => pauseStream(),
  }
}
