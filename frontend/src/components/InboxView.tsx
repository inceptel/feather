import { ChatLink } from './ChatLink'
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { bulkMarkInbox, fetchInbox, markInbox, replyInbox, type InboxCard, type InboxCounts } from '../api'
import {
  ageLabel, cardSource, computeSnoozeUntil, countStaleActive, filterInboxCards,
  previewLine, snoozeLabel, type InboxFilter, type SnoozePreset,
} from '../lib/inboxTriage'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'

type UndoEntry = { label: string; ids: string[]; patch: { archived?: boolean; unread?: boolean; snoozedUntil?: number | null } }

const EMPTY_COUNTS: InboxCounts = { action: 0, updates: 0, email: 0, chat: 0, alert: 0, snoozed: 0, unread: 0 }

function isEditableTarget(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null
  if (!n) return false
  const tag = n.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(n.isContentEditable)
}

export function InboxView(props: {
  refreshTick: number
  onOpenChat: (id: string) => void
  onUnreadChange: (n: number) => void
}) {
  const [cards, setCards] = createSignal<InboxCard[]>([])
  const [counts, setCounts] = createSignal<InboxCounts>(EMPTY_COUNTS)
  const [filter, setFilter] = createSignal<InboxFilter>('action')
  const [expandedId, setExpandedId] = createSignal<string | null>(null)
  const [focusedId, setFocusedId] = createSignal<string | null>(null)
  const [snoozePickerId, setSnoozePickerId] = createSignal<string | null>(null)
  const [showRaw, setShowRaw] = createSignal<Record<string, boolean>>({})
  const [drafts, setDrafts] = createSignal<Record<string, string>>({})
  const [busyId, setBusyId] = createSignal<string | null>(null)
  const [undo, setUndo] = createSignal<UndoEntry | null>(null)
  const [swipeId, setSwipeId] = createSignal<string | null>(null)
  const [swipeDx, setSwipeDx] = createSignal(0)

  let listRef: HTMLDivElement | undefined
  let undoTimer: ReturnType<typeof setTimeout> | undefined
  let touchState: { id: string; x0: number; y0: number; locked: 'h' | 'v' | null } | null = null

  const visible = createMemo(() => filterInboxCards(cards(), filter()))
  const staleCount = createMemo(() => countStaleActive(cards(), 72))

  function showUndo(entry: UndoEntry) {
    clearTimeout(undoTimer)
    setUndo(entry)
    undoTimer = setTimeout(() => setUndo(null), 6500)
  }

  async function load() {
    try {
      const res = await fetchInbox(filter() === 'done')
      setCards(res.cards)
      if (res.counts) setCounts(res.counts)
      props.onUnreadChange(res.actionCount ?? res.counts?.action ?? res.unread)
    } catch {}
  }

  createEffect(() => {
    void props.refreshTick
    void filter()
    void load()
  })

  createEffect(() => {
    void expandedId()
    void cards()
    queueMicrotask(() => { if (listRef) enhanceMarkdownDom(listRef) })
  })

  function advanceFocus(removedId: string) {
    const list = visible()
    const idx = list.findIndex(c => c.id === removedId)
    if (idx < 0) return
    const next = list[idx + 1] || list[idx - 1] || null
    setFocusedId(next?.id || null)
    if (expandedId() === removedId) setExpandedId(null)
    if (snoozePickerId() === removedId) setSnoozePickerId(null)
  }

  async function toggleDone(card: InboxCard) {
    const nextArchived = !card.archived
    if (nextArchived) advanceFocus(card.id)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, archived: nextArchived, unread: false, snoozedUntil: null } : c))
    await markInbox(card.id, { archived: nextArchived, unread: false })
    if (nextArchived) {
      showUndo({ label: 'Marked done', ids: [card.id], patch: { archived: false, unread: true } })
    }
    await load()
  }

  async function snoozeCard(card: InboxCard, preset: SnoozePreset) {
    const until = computeSnoozeUntil(preset)
    advanceFocus(card.id)
    setSnoozePickerId(null)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, snoozedUntil: until, archived: false, unread: false } : c))
    await markInbox(card.id, { snoozedUntil: until })
    const label = preset === '4h' ? 'Snoozed 4h' : preset === 'tomorrow' ? 'Snoozed to tomorrow 8am' : 'Snoozed to next week'
    showUndo({ label, ids: [card.id], patch: { snoozedUntil: null, unread: true } })
    await load()
  }

  async function unsnoozeCard(card: InboxCard) {
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, snoozedUntil: null, unread: true } : c))
    await markInbox(card.id, { snoozedUntil: null, unread: true })
    await load()
  }

  async function bulkClear(scope: 'updates' | 'older_than', label: string) {
    const res = await bulkMarkInbox({ scope, olderThanHours: 72, patch: { archived: true } })
    if (res.count > 0) {
      showUndo({ label: `${label} (${res.count})`, ids: res.ids, patch: { archived: false, unread: true } })
    }
    await load()
  }

  async function runUndo() {
    const u = undo()
    if (!u) return
    clearTimeout(undoTimer)
    setUndo(null)
    await bulkMarkInbox({ ids: u.ids, patch: u.patch })
    await load()
  }

  async function sendReply(card: InboxCard) {
    const text = (drafts()[card.id] || '').trim()
    if (!text) return
    setBusyId(card.id)
    try {
      await replyInbox(card.id, text)
      setDrafts(d => ({ ...d, [card.id]: '' }))
      advanceFocus(card.id)
      showUndo({ label: 'Reply sent & cleared', ids: [card.id], patch: { archived: false, unread: false } })
      await load()
    } finally { setBusyId(null) }
  }

  function focusReplyInput(cardId: string) {
    setExpandedId(cardId)
    setFocusedId(cardId)
    queueMicrotask(() => {
      const input = listRef?.querySelector(`[data-reply-id="${cardId}"]`) as HTMLInputElement | null
      input?.focus()
    })
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target)) return
      if (e.key === 'z' && undo()) { e.preventDefault(); void runUndo(); return }
      const list = visible()
      if (!list.length) return
      const curIdx = Math.max(0, list.findIndex(c => c.id === focusedId()))
      const cur = list[curIdx]
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault()
        const next = list[Math.min(list.length - 1, focusedId() ? curIdx + 1 : 0)]
        setFocusedId(next.id)
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault()
        const prev = list[Math.max(0, curIdx - 1)]
        setFocusedId(prev.id)
      } else if ((e.key === 'Enter' || e.key === ' ') && cur) {
        e.preventDefault()
        setFocusedId(cur.id)
        setExpandedId(id => id === cur.id ? null : cur.id)
      } else if (e.key === 'e' && cur) {
        e.preventDefault()
        void toggleDone(cur)
      } else if (e.key === 's' && cur && !cur.archived) {
        e.preventDefault()
        void snoozeCard(cur, 'tomorrow')
      } else if (e.key === 'r' && cur) {
        e.preventDefault()
        focusReplyInput(cur.id)
      } else if (e.key === 'o' && cur?.sessionId) {
        e.preventDefault()
        props.onOpenChat(cur.sessionId)
      }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => { window.removeEventListener('keydown', onKey); clearTimeout(undoTimer) })
  })

  function onRowTouchStart(card: InboxCard, e: TouchEvent) {
    if (card.archived || expandedId() === card.id || e.touches.length !== 1) return
    const t = e.touches[0]
    if (t.clientX < 30) return // preserve edge swipe for sidebar
    touchState = { id: card.id, x0: t.clientX, y0: t.clientY, locked: null }
  }

  function onRowTouchMove(card: InboxCard, e: TouchEvent) {
    if (!touchState || touchState.id !== card.id || !e.touches.length) return
    const dx = e.touches[0].clientX - touchState.x0
    const dy = e.touches[0].clientY - touchState.y0
    if (!touchState.locked) {
      if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { touchState.locked = 'v'; return }
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) touchState.locked = 'h'
    }
    if (touchState.locked === 'h') {
      setSwipeId(card.id)
      setSwipeDx(Math.max(-140, Math.min(140, dx)))
    }
  }

  function onRowTouchEnd(card: InboxCard) {
    const active = touchState?.id === card.id && touchState.locked === 'h'
    const dx = swipeDx()
    touchState = null
    setSwipeId(null)
    setSwipeDx(0)
    if (active && Math.abs(dx) >= 84) void toggleDone(card)
  }

  function sourceLabel(card: InboxCard): { text: string; cls: string } {
    const src = cardSource(card)
    if (src === 'email') return { text: 'Email', cls: 'inbox-src-email' }
    if (src === 'alert') return { text: 'Alert', cls: 'inbox-src-alert' }
    if (src === 'chat') return { text: card.agent || 'Chat', cls: 'inbox-src-chat' }
    return { text: 'Note', cls: '' }
  }

  const tabs: Array<{ id: InboxFilter; label: string; count?: () => number }> = [
    { id: 'action', label: 'Action', count: () => counts().action },
    { id: 'updates', label: 'Updates', count: () => counts().updates },
    { id: 'email', label: 'Email', count: () => counts().email },
    { id: 'chat', label: 'Chats', count: () => counts().chat },
    { id: 'snoozed', label: 'Snoozed', count: () => counts().snoozed },
    { id: 'done', label: 'Done' },
  ]

  return (
    <div class="scroll-body">
      <div class="page-wrap" ref={listRef}>
        <div class="inbox-header">
          <h2>Inbox</h2>
          <div class="inbox-header-actions">
            <Show when={counts().updates > 0}>
              <button class="btn" onClick={() => void bulkClear('updates', 'Cleared updates')}>
                Clear updates ({counts().updates})
              </button>
            </Show>
            <Show when={staleCount() > 0 && filter() !== 'done'}>
              <button class="btn" onClick={() => void bulkClear('older_than', 'Cleared >3d')}>
                Clear &gt;3d ({staleCount()})
              </button>
            </Show>
            <button class="icon-btn" title="Refresh" onClick={() => void load()}>↻</button>
          </div>
        </div>

        <div class="inbox-filters" role="tablist">
          <For each={tabs}>{(t) => (
            <button
              role="tab"
              aria-selected={filter() === t.id}
              class={`inbox-tab ${filter() === t.id ? 'active' : ''}`}
              onClick={() => { setFilter(t.id); setExpandedId(null); setSnoozePickerId(null) }}
            >
              {t.label}
              <Show when={t.count && t.count() > 0}>
                <span class="inbox-tab-count">{t.count!()}</span>
              </Show>
            </button>
          )}</For>
        </div>

        <Show when={visible().length > 0} fallback={
          <div class="inbox-empty">
            <strong>{filter() === 'action' ? 'Inbox zero' : `No ${filter()} items`}</strong>
            <span>
              {filter() === 'action'
                ? 'Nothing needs your input right now. Routine replies stay in Updates and auto-expire after 48h.'
                : 'Items matching this filter will appear here.'}
            </span>
          </div>
        }>
          <div class="inbox-list">
            <For each={visible()}>{(card) => {
              const src = sourceLabel(card)
              const isExpanded = () => expandedId() === card.id
              const isFocused = () => focusedId() === card.id
              const isSwiping = () => swipeId() === card.id
              const tx = () => isSwiping() ? `translateX(${swipeDx()}px)` : undefined
              return (
                <div class="inbox-row-shell" data-testid="inbox-card">
                  <Show when={!card.archived}>
                    <div class="inbox-swipe-bg"><span>✓ Done</span><span>✓ Done</span></div>
                  </Show>
                  <div
                    class={`inbox-row ${isSwiping() ? 'swiping' : ''} ${isFocused() ? 'focused' : ''} ${isExpanded() ? 'expanded' : ''}`}
                    style={tx() ? { transform: tx() } : undefined}
                    onTouchStart={e => onRowTouchStart(card, e)}
                    onTouchMove={e => onRowTouchMove(card, e)}
                    onTouchEnd={() => onRowTouchEnd(card)}
                  >
                    <div
                      class="inbox-row-main"
                      onClick={() => { setFocusedId(card.id); setExpandedId(id => id === card.id ? null : card.id) }}
                    >
                      <span class={`inbox-dot ${card.kind === 'needs_you' && !card.archived ? 'needs' : (card.unread ? 'unread' : '')}`} />
                      <span class={`inbox-src ${src.cls}`}>{src.text}</span>
                      <div class="inbox-row-copy">
                        <div class="inbox-row-top">
                          <span class="inbox-headline">{card.headline}</span>
                          <Show when={card.chatTitle && card.chatTitle !== card.headline}>
                            <span class="inbox-chat-tag">{card.chatTitle}</span>
                          </Show>
                        </div>
                        <div class="inbox-preview">
                          {card.snoozedUntil && filter() === 'snoozed'
                            ? `Returns ${snoozeLabel(card.snoozedUntil)} · ${previewLine(card)}`
                            : previewLine(card)}
                        </div>
                      </div>
                      <span class="inbox-age">{ageLabel(card.updatedAt)}</span>
                      <div class="inbox-row-actions" onClick={e => e.stopPropagation()}>
                        <Show when={!card.archived && filter() !== 'snoozed'}>
                          <button
                            class="inbox-act-btn"
                            title="Snooze (s)"
                            onClick={() => setSnoozePickerId(id => id === card.id ? null : card.id)}
                          >⏰</button>
                        </Show>
                        <Show when={filter() === 'snoozed'}>
                          <button class="btn btn-ghost" onClick={() => void unsnoozeCard(card)}>Wake</button>
                        </Show>
                        <button
                          class="inbox-act-btn inbox-act-done"
                          title={card.archived ? 'Restore' : 'Done (e)'}
                          onClick={() => void toggleDone(card)}
                        >{card.archived ? '↩' : '✓'}</button>
                      </div>
                    </div>

                    <Show when={snoozePickerId() === card.id}>
                      <div class="inbox-snooze-bar" onClick={e => e.stopPropagation()}>
                        <span class="muted">Snooze:</span>
                        <button class="inbox-snooze-chip" onClick={() => void snoozeCard(card, '4h')}>In 4 hours</button>
                        <button class="inbox-snooze-chip" onClick={() => void snoozeCard(card, 'tomorrow')}>Tomorrow 8am</button>
                        <button class="inbox-snooze-chip" onClick={() => void snoozeCard(card, 'week')}>Next week</button>
                      </div>
                    </Show>

                    <Show when={isExpanded()}>
                      <div class="inbox-detail">
                        <div class="markdown" innerHTML={renderMarkdown(card.summary || '')} />
                        <Show when={card.question}>
                          <div class="inbox-question">{card.question}</div>
                        </Show>
                        <Show when={card.rawText && showRaw()[card.id]}>
                          <pre class="tool-pre">{card.rawText}</pre>
                        </Show>
                        <Show when={card.lastReply}>{(r) => (
                          <div class="muted">Last reply: “{r().text}”</div>
                        )}</Show>
                        <div class="inbox-reply-bar">
                          <input
                            class="search-input inbox-reply-input"
                            data-reply-id={card.id}
                            placeholder={card.sessionId ? `Reply to ${card.chatTitle}…` : 'Reply (opens a new chat)…'}
                            value={drafts()[card.id] || ''}
                            onInput={e => setDrafts(d => ({ ...d, [card.id]: e.currentTarget.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') void sendReply(card) }}
                          />
                          <button class="btn btn-primary" disabled={busyId() === card.id} onClick={() => void sendReply(card)}>
                            {busyId() === card.id ? 'Sending…' : 'Reply'}
                          </button>
                          <Show when={card.sessionId}>
                            <ChatLink chatId={card.sessionId} class="btn" open={() => props.onOpenChat(card.sessionId!)}>Open chat</ChatLink>
                          </Show>
                          <Show when={card.rawText}>
                            <button class="btn btn-ghost" onClick={() => setShowRaw(m => ({ ...m, [card.id]: !m[card.id] }))}>
                              {showRaw()[card.id] ? 'Less' : 'Full'}
                            </button>
                          </Show>
                        </div>
                      </div>
                    </Show>
                  </div>
                </div>
              )
            }}</For>
          </div>
          <div class="inbox-kbd-hint">j/k move · Enter expand · e done · s snooze · r reply · o open chat · z undo</div>
        </Show>

        <Show when={undo()}>{(u) => (
          <div class="inbox-toast" role="status">
            <span>{u().label}</span>
            <button class="btn btn-primary" onClick={() => void runUndo()}>Undo</button>
          </div>
        )}</Show>
      </div>
    </div>
  )
}
