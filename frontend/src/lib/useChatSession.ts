import { createEffect, createSignal, onCleanup, untrack, type Accessor } from 'solid-js'
import { fetchMessages, sendMessage, type ChatMessage } from '../api'
import { mergeSnapshotWithPending, reconcileIncomingMessage } from './delivery'
import { subscribeSessionStream, type StreamStatus } from './chatStream'
import { toolIntentTransition } from './toolIntentStatus'

export function createChatSession(opts: {
  currentChatId: Accessor<string | null>
  onFrontUpdated: () => void
  onSessionsChanged: () => void
  onResetMenu?: () => void
}) {
  const [messages, setMessages] = createSignal<ChatMessage[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [nextBefore, setNextBefore] = createSignal(0)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [liveStream, setLiveStream] = createSignal('')
  const [working, setWorking] = createSignal(false)
  const [activeIntent, setActiveIntent] = createSignal<string | null>(null)
  const [streamStatus, setStreamStatus] = createSignal<StreamStatus>('connected')

  let selectionGen = 0
  let liveArrivals = 0
  const optimisticOwner = new Map<string, string>() // optimistic bubble uuid -> chat id

  // Subscribe to SSE BEFORE loading snapshot so zero live events are dropped during load.
  createEffect(() => {
    const id = opts.currentChatId()
    const myGen = ++selectionGen
    liveArrivals = 0
    opts.onResetMenu?.()
    if (!id) {
      setMessages([]); setLiveStream(''); setWorking(false); setActiveIntent(null); setStreamStatus('connected')
      return
    }

    setLiveStream('')
    setStreamStatus('connected')
    let snapshotReady = false
    let snapshotCursor = 0
    const buffered: Array<{ kind: 'msg'; msg: ChatMessage; cursor: number } | { kind: 'turn_end'; cursor: number }> = []

    function applyLiveMessage(msg: ChatMessage, cursor: number) {
      if (snapshotReady && cursor > 0 && cursor <= snapshotCursor) return
      setLiveStream('')
      liveArrivals++
      setMessages(prev => reconcileIncomingMessage(prev, msg))
      const next = toolIntentTransition({ status: activeIntent() || '', working: working() }, msg)
      setWorking(next.working)
      setActiveIntent(next.status || null)
    }

    function applyTurnEnd(cursor: number) {
      if (snapshotReady && cursor > 0 && cursor <= snapshotCursor) return
      setWorking(false)
      setActiveIntent(null)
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
      onStatus: st => { if (myGen === selectionGen) setStreamStatus(st) },
      onReconnected: () => { if (myGen === selectionGen) opts.onSessionsChanged() },
    })

    // Load snapshot + auto-anchor past tool-only tails (up to 4 pages / 480 msgs)
    void (async () => {
      try {
        const res = await fetchMessages(id, 120, 0)
        let acc = res.messages
        let before = res.nextBefore
        let more = res.hasMore
        const hasRealUser = (list: ChatMessage[]) => list.some(m => m.role === 'user' && (m.content || []).some(b => b.type === 'text' && b.text?.trim()))
        for (let pages = 0; pages < 3 && more && !hasRealUser(acc); pages++) {
          const older = await fetchMessages(id, 120, before)
          acc = [...older.messages, ...acc]
          before = older.nextBefore
          more = older.hasMore
        }
        if (myGen !== selectionGen) return
        snapshotCursor = res.cursor
        sub.setCursor(res.cursor)
        const pending = untrack(messages).filter(m => optimisticOwner.get(m.uuid || '') === id)
        setMessages(mergeSnapshotWithPending(acc.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m), pending))
        setHasMore(more)
        setNextBefore(before)
        setWorking(Boolean(res.working) || pending.length > 0)
        setActiveIntent(res.activeToolIntent || null)
        snapshotReady = true
        for (const ev of buffered) {
          if (ev.kind === 'msg') applyLiveMessage(ev.msg, ev.cursor)
          else applyTurnEnd(ev.cursor)
        }
        buffered.length = 0
      } catch (err) {
        console.warn('[chat] snapshot load failed:', err)
      }
    })()

    onCleanup(() => sub.close())
  })

  async function handleSend(targetId: string, text: string, messageId: string) {
    if (!targetId) return
    const tempId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    if (opts.currentChatId() === targetId) {
      optimisticOwner.set(tempId, targetId)
      setMessages(prev => [...prev, { uuid: tempId, role: 'user', timestamp: new Date().toISOString(), content: [{ type: 'text', text }], delivery: 'sent' }])
      setWorking(true)
    }
    try {
      await sendMessage(targetId, text, messageId)
    } catch (err) {
      optimisticOwner.delete(tempId)
      if (opts.currentChatId() === targetId) {
        setMessages(prev => prev.filter(m => m.uuid !== tempId))
        setWorking(false)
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
    setWorking(false)
    setActiveIntent(null)
  }

  return {
    messages, hasMore, loadingMore, liveStream, working, activeIntent, streamStatus,
    handleSend, handleLoadMore, clearWorking,
  }
}
