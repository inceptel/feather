import { createEffect, createSignal, onCleanup, untrack, type Accessor } from 'solid-js'
import { fetchMessages, sendMessage, type ChatMessage } from '../api'
import { chatSnapshotCache } from './chatCache'
import {
  deriveTranscriptWorking,
  isOptimisticMessage,
  mergeSnapshotWithPending,
  nextPendingExpiryMs,
  pruneStalePending,
  reconcileIncomingMessage,
} from './delivery'
import { subscribeSessionStream, type StreamStatus } from './chatStream'
import { toolIntentTransition } from './toolIntentStatus'

const SNAPSHOT_TIMEOUT_MS = 15_000

export function createChatSession(opts: {
  currentChatId: Accessor<string | null>
  onFrontUpdated: () => void
  onSessionsChanged: () => void
  onResetMenu?: () => void
  onStreamStatus?: (status: StreamStatus) => void
}) {
  const [messages, setMessages] = createSignal<ChatMessage[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [nextBefore, setNextBefore] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [loadError, setLoadError] = createSignal<string | null>(null)
  const [showingCached, setShowingCached] = createSignal(false)
  const [liveStream, setLiveStream] = createSignal('')
  const [working, setWorking] = createSignal(false)
  const [activeIntent, setActiveIntent] = createSignal<string | null>(null)
  const [streamStatus, setStreamStatus] = createSignal<StreamStatus>('connected')

  let selectionGen = 0
  let liveArrivals = 0
  let retryActiveChat: ((force?: boolean) => void) | null = null
  let reconnectActiveStream: (() => void) | null = null
  let pauseActiveStream: (() => void) | null = null
  let triggerStaleCheck: (() => void) | null = null
  const pendingByChat = new Map<string, ChatMessage[]>()

  function getPending(chatId: string): ChatMessage[] {
    return pendingByChat.get(chatId) || []
  }

  function addPending(chatId: string, msg: ChatMessage) {
    pendingByChat.set(chatId, [...getPending(chatId), msg])
  }

  function dropPending(chatId: string, uuid: string) {
    const next = getPending(chatId).filter(m => m.uuid !== uuid)
    if (next.length) pendingByChat.set(chatId, next)
    else pendingByChat.delete(chatId)
  }

  function syncPendingFromMessages(chatId: string, list: ChatMessage[]) {
    const stillPending = list.filter(isOptimisticMessage)
    if (stillPending.length) pendingByChat.set(chatId, stillPending)
    else pendingByChat.delete(chatId)
  }

  // Subscribe to SSE BEFORE loading snapshot so zero live events are dropped during load.
  createEffect(() => {
    const id = opts.currentChatId()
    const myGen = ++selectionGen
    liveArrivals = 0
    retryActiveChat = null
    reconnectActiveStream = null
    pauseActiveStream = null
    triggerStaleCheck = null
    opts.onResetMenu?.()
    if (!id) {
      setMessages([]); setHasMore(false); setNextBefore(0); setLoading(false); setLoadingMore(false)
      setLoadError(null); setShowingCached(false); setLiveStream(''); setWorking(false); setActiveIntent(null)
      setStreamStatus('connected')
      return
    }

    // Immediately switch view away from the previous chat: show cached snapshot if we have it,
    // otherwise clear messages right away so stale contents from the previous chat never linger.
    const cached = chatSnapshotCache.get(id)
    const pending = getPending(id)
    setLiveStream('')
    setLoadError(null)
    setLoadingMore(false)
    setActiveIntent(null)
    setStreamStatus('connected')
    if (cached) {
      const mergedCached = mergeSnapshotWithPending(cached.messages, pending)
      syncPendingFromMessages(id, mergedCached)
      setMessages(mergedCached)
      setWorking(getPending(id).length > 0)
      setHasMore(cached.hasMore)
      setNextBefore(cached.nextBefore)
      setLoading(false)
      setShowingCached(true)
    } else {
      setMessages(pending)
      setWorking(pending.length > 0)
      setHasMore(false)
      setNextBefore(0)
      setLoading(true)
      setShowingCached(false)
    }

    let snapshotReady = false
    let snapshotCursor = cached?.cursor || 0
    let snapshotAbort: AbortController | null = null
    let inFlight = false
    let staleTimer: ReturnType<typeof setTimeout> | null = null
    const buffered: Array<{ kind: 'msg'; msg: ChatMessage; cursor: number } | { kind: 'turn_end'; cursor: number }> = []

    function clearStaleTimer() {
      if (staleTimer) { clearTimeout(staleTimer); staleTimer = null }
    }

    function schedulePendingStaleCheck(knownWorking?: boolean) {
      clearStaleTimer()
      if (!getPending(id!).length) return
      const delayMs = nextPendingExpiryMs(untrack(messages), knownWorking === undefined ? {} : { working: knownWorking })
      if (delayMs === null) return
      staleTimer = setTimeout(() => {
        staleTimer = null
        if (myGen !== selectionGen) return
        setMessages(prev => {
          const next = pruneStalePending(prev)
          syncPendingFromMessages(id!, next)
          return next
        })
        if (!getPending(id!).length && !deriveTranscriptWorking(untrack(messages))) {
          setWorking(false)
          setActiveIntent(null)
        } else {
          schedulePendingStaleCheck()
        }
      }, Math.max(250, delayMs))
    }

    triggerStaleCheck = () => schedulePendingStaleCheck()

    function persistCurrent(cursorVal: number) {
      const current = untrack(messages).filter(m => !isOptimisticMessage(m))
      chatSnapshotCache.set(id!, {
        messages: current,
        hasMore: untrack(hasMore),
        nextBefore: untrack(nextBefore),
        cursor: cursorVal,
        cachedAt: Date.now(),
      })
    }

    function applyLiveMessage(msg: ChatMessage, cursor: number) {
      if (snapshotReady && cursor > 0 && cursor <= snapshotCursor) return
      setLiveStream('')
      liveArrivals++
      setMessages(prev => {
        const next = reconcileIncomingMessage(prev, msg)
        syncPendingFromMessages(id!, next)
        return next
      })
      const hasPending = getPending(id!).length > 0
      const next = toolIntentTransition({ status: activeIntent() || '', working: working() }, msg)
      setWorking(next.working || hasPending)
      setActiveIntent(next.status || null)
      if (cursor > snapshotCursor) snapshotCursor = cursor
      persistCurrent(snapshotCursor)
      if (hasPending) schedulePendingStaleCheck(next.working)
      else clearStaleTimer()
    }

    function applyTurnEnd(cursor: number) {
      if (snapshotReady && cursor > 0 && cursor <= snapshotCursor) return
      const hasPending = getPending(id!).length > 0
      setWorking(hasPending)
      setActiveIntent(null)
      if (hasPending) schedulePendingStaleCheck(false)
      else clearStaleTimer()
    }

    async function loadSnapshot(force = false) {
      if (myGen !== selectionGen) return
      if (inFlight && !force) return
      snapshotAbort?.abort()
      const ac = new AbortController()
      snapshotAbort = ac
      inFlight = true
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; ac.abort() }, SNAPSHOT_TIMEOUT_MS)

      if (!untrack(messages).length) setLoading(true)
      setLoadError(null)
      try {
        const res = await fetchMessages(id!, 120, 0, { signal: ac.signal })
        let acc = res.messages
        let before = res.nextBefore
        let more = res.hasMore
        const hasRealUser = (list: ChatMessage[]) =>
          list.some(m => m.role === 'user' && (m.content || []).some(b => b.type === 'text' && b.text?.trim()))
        for (let pages = 0; pages < 3 && more && !hasRealUser(acc); pages++) {
          const older = await fetchMessages(id!, 120, before, { signal: ac.signal })
          acc = [...older.messages, ...acc]
          before = older.nextBefore
          more = older.hasMore
        }
        if (myGen !== selectionGen || ac.signal.aborted) return
        snapshotCursor = res.cursor
        sub.setCursor(res.cursor)
        const normalized = acc.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m)
        const merged = mergeSnapshotWithPending(normalized, getPending(id!), { working: Boolean(res.working) })
        syncPendingFromMessages(id!, merged)
        setMessages(merged)
        setHasMore(more)
        setNextBefore(before)
        const hasPending = getPending(id!).length > 0
        setWorking(Boolean(res.working) || hasPending)
        setActiveIntent(res.activeToolIntent || null)
        setLoading(false)
        setLoadError(null)
        setShowingCached(false)
        snapshotReady = true
        if (hasPending) schedulePendingStaleCheck(Boolean(res.working))
        else clearStaleTimer()
        chatSnapshotCache.set(id!, {
          messages: normalized,
          hasMore: more,
          nextBefore: before,
          cursor: res.cursor,
          cachedAt: Date.now(),
        })
        for (const ev of buffered) {
          if (ev.kind === 'msg') applyLiveMessage(ev.msg, ev.cursor)
          else applyTurnEnd(ev.cursor)
        }
        buffered.length = 0
      } catch (err: any) {
        if (myGen !== selectionGen) return
        if (ac.signal.aborted && !timedOut) return
        console.warn('[chat] snapshot load failed:', id, err)
        setLoading(false)
        setLoadError(timedOut ? 'Timed out loading chat — check connection' : (err?.message || 'Could not load chat messages'))
      } finally {
        clearTimeout(timer)
        if (snapshotAbort === ac) { snapshotAbort = null; inFlight = false }
      }
    }

    const sub = subscribeSessionStream(id, null, {
      onMessage(msg, cursor) {
        if (myGen !== selectionGen) return
        if (!snapshotReady) { buffered.push({ kind: 'msg', msg, cursor }); return }
        applyLiveMessage(msg, cursor)
      },
      onTurnEnd(cursor) {
        if (myGen !== selectionGen) return
        if (!snapshotReady) { buffered.push({ kind: 'turn_end', cursor }); return }
        applyTurnEnd(cursor)
      },
      onAgentEvent(ev) {
        if (myGen !== selectionGen) return
        if (ev.type === 'assistant_snapshot' && typeof ev.text === 'string') { setLiveStream(ev.text); setWorking(true) }
        else if (ev.type === 'assistant_end' || ev.type === 'agent_end') { setLiveStream(''); setWorking(false); setActiveIntent(null) }
      },
      onFrontUpdated: () => { if (myGen === selectionGen) opts.onFrontUpdated() },
      onAutopilot: () => { if (myGen === selectionGen) opts.onSessionsChanged() },
      onStatus: st => {
        if (myGen !== selectionGen) return
        setStreamStatus(st)
        opts.onStreamStatus?.(st)
        if (st === 'connected' && (!snapshotReady || untrack(loadError) || untrack(showingCached))) {
          void loadSnapshot(false)
        }
      },
      onReconnected: () => {
        if (myGen !== selectionGen) return
        opts.onSessionsChanged()
        void loadSnapshot(false)
      },
    })

    retryActiveChat = (force = true) => { void loadSnapshot(force) }
    reconnectActiveStream = () => { sub.reconnectNow(); void loadSnapshot(false) }
    pauseActiveStream = () => { sub.pause() }
    void loadSnapshot(true)

    onCleanup(() => {
      clearStaleTimer()
      triggerStaleCheck = null
      reconnectActiveStream = null
      pauseActiveStream = null
      snapshotAbort?.abort()
      sub.close()
    })
  })

  async function handleSend(targetId: string, text: string, messageId: string) {
    if (!targetId) return
    const tempId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const baseList = opts.currentChatId() === targetId
      ? untrack(messages)
      : (chatSnapshotCache.get(targetId)?.messages || [])
    let afterUuid: string | undefined
    for (let i = baseList.length - 1; i >= 0; i--) {
      if (!isOptimisticMessage(baseList[i]) && baseList[i].uuid) {
        afterUuid = baseList[i].uuid
        break
      }
    }
    const optMsg: ChatMessage = {
      uuid: tempId, role: 'user', timestamp: new Date().toISOString(),
      content: [{ type: 'text', text }], delivery: 'sent',
      ...(afterUuid ? { afterUuid } : {}),
    }
    addPending(targetId, optMsg)
    if (opts.currentChatId() === targetId) {
      setMessages(prev => [...prev, optMsg])
      setWorking(true)
      triggerStaleCheck?.()
    }
    try {
      const result = await sendMessage(targetId, text, messageId)
      if (!result?.ok) throw new Error('Send not confirmed. Check the chat before retrying.')
    } catch (err) {
      dropPending(targetId, tempId)
      if (opts.currentChatId() === targetId) {
        setMessages(prev => prev.filter(m => m.uuid !== tempId))
        if (!getPending(targetId).length && !deriveTranscriptWorking(untrack(messages))) {
          setWorking(false)
        }
      }
      throw err
    }
  }

  async function handleLoadMore() {
    const id = opts.currentChatId()
    const myGen = selectionGen
    if (!id || loadingMore()) return
    setLoadingMore(true)
    try {
      const res = await fetchMessages(id, 100, nextBefore() + liveArrivals)
      if (myGen !== selectionGen || opts.currentChatId() !== id) return
      const older = res.messages.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m)
      setMessages(prev => {
        const seen = new Set(prev.map(m => m.uuid))
        return [...older.filter(m => !seen.has(m.uuid)), ...prev]
      })
      setHasMore(res.hasMore)
      setNextBefore(Math.max(0, res.nextBefore - liveArrivals))
    } finally {
      if (myGen === selectionGen) setLoadingMore(false)
    }
  }

  function clearWorking() {
    const id = opts.currentChatId()
    if (id) {
      pendingByChat.delete(id)
      setMessages(prev => prev.filter(m => !isOptimisticMessage(m)))
      triggerStaleCheck?.()
    }
    setWorking(false)
    setActiveIntent(null)
  }

  function retry() {
    retryActiveChat?.(true)
  }

  function reconnectNow() {
    reconnectActiveStream?.()
  }

  function pauseStream() {
    pauseActiveStream?.()
  }

  return {
    messages, hasMore, loading, loadingMore, loadError, showingCached, liveStream, working, activeIntent, streamStatus,
    handleSend, handleLoadMore, clearWorking, retry, reconnectNow, pauseStream,
  }
}
