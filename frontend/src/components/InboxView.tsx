import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import {
  bulkMarkInbox, fetchInbox, huhAllInbox, markInbox,
  type InboxAttachment, type InboxCard, type InboxCounts,
} from '../api'
import {
  ageLabel, cardAvatarTone, cardBadgeLabel, cardInitials, computeSnoozeUntil,
  filterInboxCards, hasArchiveAck, previewLine, snoozeLabel, tightBubbleText,
  type InboxFilter, type SnoozePreset,
} from '../lib/inboxTriage'
import { InboxFullscreenModal } from './InboxRichCard'
import { InboxRouterDrawer } from './InboxRouterDrawer'
import { InboxThreadPane } from './InboxThreadPane'

type UndoEntry = { label: string; ids: string[]; patch: { archived?: boolean; unread?: boolean; snoozedUntil?: number | null } }

const EMPTY_COUNTS: InboxCounts = { action: 0, updates: 0, email: 0, chat: 0, alert: 0, snoozed: 0, unread: 0 }

function isEditableTarget(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null
  if (!n) return false
  return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || Boolean(n.isContentEditable)
}

export function InboxView(props: {
  refreshTick: number
  onOpenChat: (id: string) => void
  onUnreadChange: (n: number) => void
}) {
  const [cards, setCards] = createSignal<InboxCard[]>([])
  const [counts, setCounts] = createSignal<InboxCounts>(EMPTY_COUNTS)
  const [filter, setFilter] = createSignal<InboxFilter>('all')
  const [query, setQuery] = createSignal('')
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [mobileInChat, setMobileInChat] = createSignal(false)
  const [routerOpen, setRouterOpen] = createSignal(false)
  const [huhBusy, setHuhBusy] = createSignal(false)
  const [undo, setUndo] = createSignal<UndoEntry | null>(null)
  const [fullscreen, setFullscreen] = createSignal<{ card: InboxCard; attachment?: InboxAttachment | null } | null>(null)

  let focusReplyFn: (() => void) | null = null
  let undoTimer: ReturnType<typeof setTimeout> | undefined

  const visible = createMemo(() => {
    const base = filterInboxCards(cards(), filter())
    const q = query().trim().toLowerCase()
    if (!q) return base
    return base.filter(c => `${c.chatTitle} ${c.headline} ${c.summary} ${c.question || ''}`.toLowerCase().includes(q))
  })

  const selectedCard = createMemo(() => {
    const id = selectedId()
    const list = visible()
    return list.find(c => c.id === id) || list[0] || null
  })

  function showToast(entry: UndoEntry) {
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
    } catch (err: any) {
      console.warn('[inbox] load failed:', err?.message || err)
    }
  }

  createEffect(() => {
    void props.refreshTick
    void filter()
    void load()
  })

  function selectCard(card: InboxCard) {
    setSelectedId(card.id)
    setMobileInChat(true)
    if (card.unread) {
      setCards(prev => prev.map(c => c.id === card.id ? { ...c, unread: false } : c))
      void markInbox(card.id, { unread: false }).catch(() => {})
    }
  }

  function advanceAfterRemove(removedId: string) {
    const list = visible()
    const idx = list.findIndex(c => c.id === removedId)
    const next = list[idx + 1] || list[idx - 1] || null
    setSelectedId(next?.id || null)
    if (!next) setMobileInChat(false)
  }

  async function toggleClear(card: InboxCard) {
    const nextArch = !card.archived
    if (nextArch) advanceAfterRemove(card.id)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, archived: nextArch, unread: false, snoozedUntil: null } : c))
    await markInbox(card.id, { archived: nextArch, unread: false })
    if (nextArch) showToast({ label: 'Cleared thread', ids: [card.id], patch: { archived: false, unread: true } })
    await load()
  }

  async function snooze(card: InboxCard, preset: SnoozePreset) {
    const until = computeSnoozeUntil(preset)
    advanceAfterRemove(card.id)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, snoozedUntil: until, archived: false, unread: false } : c))
    await markInbox(card.id, { snoozedUntil: until })
    const label = preset === '4h' ? 'Snoozed 4h' : preset === 'tomorrow' ? 'Snoozed to tomorrow 8am' : 'Snoozed to next week'
    showToast({ label, ids: [card.id], patch: { snoozedUntil: null, unread: true } })
    await load()
  }

  async function runUndo() {
    const u = undo()
    if (!u) return
    clearTimeout(undoTimer)
    setUndo(null)
    if (u.ids.length) await bulkMarkInbox({ ids: u.ids, patch: u.patch })
    await load()
  }

  async function handleHuhAll() {
    if (huhBusy()) return
    setHuhBusy(true)
    try {
      const res = await huhAllInbox({ limit: 20 })
      showToast({ label: `Sent HUH check-in to ${res.count} chat${res.count === 1 ? '' : 's'}`, ids: [], patch: {} })
      await load()
    } catch (err: any) {
      showToast({ label: err?.message || 'HUH All failed', ids: [], patch: {} })
    } finally {
      setHuhBusy(false)
    }
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target) || fullscreen()) return
      if (e.key === 'z' && undo()?.ids.length) { e.preventDefault(); void runUndo(); return }
      const list = visible()
      if (!list.length) return
      const curIdx = Math.max(0, list.findIndex(c => c.id === selectedCard()?.id))
      const cur = list[curIdx]
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault(); setSelectedId(list[Math.min(list.length - 1, curIdx + 1)].id)
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault(); setSelectedId(list[Math.max(0, curIdx - 1)].id)
      } else if (e.key === 'e' && cur) {
        e.preventDefault(); void toggleClear(cur)
      } else if (e.key === 's' && cur && !cur.archived) {
        e.preventDefault(); void snooze(cur, 'tomorrow')
      } else if (e.key === 'r' && cur) {
        e.preventDefault(); setMobileInChat(true); queueMicrotask(() => focusReplyFn?.())
      } else if (e.key === 'o' && cur?.sessionId) {
        e.preventDefault(); props.onOpenChat(cur.sessionId)
      }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => { window.removeEventListener('keydown', onKey); clearTimeout(undoTimer) })
  })

  const tabs: Array<{ id: InboxFilter; label: string; count?: () => number }> = [
    { id: 'all', label: 'All', count: () => counts().action + counts().updates },
    { id: 'action', label: 'Needs you', count: () => counts().action },
    { id: 'chat', label: 'Chats', count: () => counts().chat },
    { id: 'email', label: 'Email', count: () => counts().email },
    { id: 'updates', label: 'Updates', count: () => counts().updates },
    { id: 'snoozed', label: 'Snoozed', count: () => counts().snoozed },
    { id: 'done', label: 'Done' },
  ]

  return (
    <div class={`inbox-imsg ${mobileInChat() ? 'in-chat' : ''}`}>
      <aside class="imsg-rail">
        <div class="imsg-rail-top">
          <div class="imsg-head-bar">
            <h2>Inbox</h2>
            <button type="button" class="imsg-btn warn" disabled={huhBusy()} onClick={() => void handleHuhAll()}>
              {huhBusy() ? 'Pinging…' : '⚡ HUH All'}
            </button>
            <button type="button" class="imsg-btn pri" onClick={() => { setRouterOpen(v => !v); setMobileInChat(true) }}>
              ✎ New
            </button>
          </div>
          <div class="imsg-search">
            <span aria-hidden="true">⌕</span>
            <input placeholder="Search threads, emails, agents…" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
          </div>
          <div class="imsg-filters" role="tablist">
            <For each={tabs}>{(t) => (
              <button
                type="button"
                role="tab"
                aria-selected={filter() === t.id}
                class={`imsg-tab ${filter() === t.id ? 'on' : ''}`}
                onClick={() => { setFilter(t.id); setMobileInChat(false) }}
              >
                {t.label}
                <Show when={t.count && t.count() > 0}><span class="imsg-tab-num">{t.count!()}</span></Show>
              </button>
            )}</For>
          </div>
        </div>

        <div class="imsg-list">
          <For each={visible()} fallback={
            <div class="imsg-empty">
              <strong>{filter() === 'action' ? 'Inbox zero' : 'Nothing here'}</strong>
              <span>Tap ✎ New to route a quick voice or text message.</span>
            </div>
          }>{(card, idx) => {
            const isSel = () => selectedCard()?.id === card.id
            const ack = () => hasArchiveAck(card)
            const stCls = () => ack() ? 'done' : card.kind === 'needs_you' ? 'needs' : card.unread ? 'unread' : 'read'
            return (
              <button
                type="button"
                data-testid="inbox-card"
                class={`imsg-row imsg-enter ${isSel() ? 'on' : ''}`}
                style={{ '--stagger': String(Math.min(idx(), 7)) }}
                onClick={() => selectCard(card)}
              >
                <div class={`imsg-av ${cardAvatarTone(card)}`}>{cardInitials(card)}</div>
                <div class="imsg-rcopy">
                  <div class="imsg-rtop">
                    <i class={`imsg-st ${stCls()}`} aria-hidden="true" />
                    <span class="imsg-rname">{card.chatTitle || card.headline}</span>
                    <time class="imsg-rtime">{ageLabel(card.updatedAt)}</time>
                  </div>
                  <div class="imsg-rtxt">
                    {card.snoozedUntil && filter() === 'snoozed'
                      ? `Returns ${snoozeLabel(card.snoozedUntil)} · ${previewLine(card)}`
                      : tightBubbleText(card)}
                  </div>
                  <div class="imsg-rtags">
                    <span class="imsg-tag">{cardBadgeLabel(card)}</span>
                    <Show when={(card.attachments?.length || 0) > 0}><span class="imsg-tag vis">Visual</span></Show>
                    <Show when={ack()}><span class="imsg-tag ack">✓ Archive OK</span></Show>
                  </div>
                </div>
              </button>
            )
          }}</For>
        </div>
      </aside>

      <section class="imsg-main">
        <InboxRouterDrawer
          open={routerOpen()}
          onClose={() => setRouterOpen(false)}
          onRouted={() => void load()}
          onOpenChat={props.onOpenChat}
        />
        <Show when={selectedCard()} fallback={
          <div class="imsg-empty-stage">
            <button type="button" class="imsg-back" aria-label="Back to list" onClick={() => setMobileInChat(false)}>‹</button>
            <strong>All caught up</strong>
            <span>Select a thread or tap ✎ New to send a routed message.</span>
          </div>
        }>{(card) => (
          <InboxThreadPane
            card={card()}
            onBack={() => setMobileInChat(false)}
            onOpenChat={props.onOpenChat}
            onFullscreen={(c, att) => setFullscreen({ card: c, attachment: att })}
            onClear={toggleClear}
            onSnooze={snooze}
            onReload={load}
            onFocusRef={fn => { focusReplyFn = fn }}
          />
        )}</Show>
      </section>

      <Show when={fullscreen()}>{(fs) => (
        <InboxFullscreenModal card={fs().card} attachment={fs().attachment} onClose={() => setFullscreen(null)} />
      )}</Show>

      <Show when={undo()}>{(u) => (
        <div class="inbox-toast" role="status">
          <span>{u().label}</span>
          <Show when={u().ids.length > 0}>
            <button type="button" class="imsg-btn pri" onClick={() => void runUndo()}>Undo</button>
          </Show>
        </div>
      )}</Show>
    </div>
  )
}
