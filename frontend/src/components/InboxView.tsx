import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import {
  addAutoSwipeRule, bulkMarkInbox, fetchInbox, huhAllInbox, markInbox, moveInboxToList, replyInbox,
  type AutoSwipeAction, type InboxAttachment, type InboxCard, type InboxCounts,
} from '../api'
import {
  computeSnoozeUntil, countStaleActive, filterInboxCards,
  type InboxFilter, type SnoozePreset,
} from '../lib/inboxTriage'
import { InboxListModal, InboxZeroHelperModal } from './InboxMailboxModals'
import { InboxFullscreenModal } from './InboxRichCard'
import { InboxRouterDrawer } from './InboxRouterDrawer'
import { InboxSnoozeModal } from './InboxSnoozeModal'
import { InboxSwipeRow } from './InboxSwipeRow'
import { InboxThreadPane } from './InboxThreadPane'

type UndoEntry = {
  label: string
  ids: string[]
  patch: { archived?: boolean; unread?: boolean; snoozedUntil?: number | null }
  learn?: { match: string; action: AutoSwipeAction }
}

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
  const [lastInboxSub, setLastInboxSub] = createSignal<InboxFilter>('all')
  const [query, setQuery] = createSignal('')
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [mobileInChat, setMobileInChat] = createSignal(false)
  const [routerOpen, setRouterOpen] = createSignal(false)
  const [zeroOpen, setZeroOpen] = createSignal(false)
  const [snoozeTarget, setSnoozeTarget] = createSignal<InboxCard | null>(null)
  const [listTarget, setListTarget] = createSignal<InboxCard | null>(null)
  const [huhBusy, setHuhBusy] = createSignal(false)
  const [undo, setUndo] = createSignal<UndoEntry | null>(null)
  const [fullscreen, setFullscreen] = createSignal<{ card: InboxCard; attachment?: InboxAttachment | null } | null>(null)

  let focusReplyFn: (() => void) | null = null
  let undoTimer: ReturnType<typeof setTimeout> | undefined

  const isInboxBucket = () => filter() !== 'snoozed' && filter() !== 'done'
  const staleCount = createMemo(() => countStaleActive(cards(), 72))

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
    undoTimer = setTimeout(() => setUndo(null), 7000)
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

  function switchTopMode(mode: 'snoozed' | 'inbox' | 'done') {
    setMobileInChat(false)
    if (mode === 'inbox') setFilter(lastInboxSub())
    else setFilter(mode)
  }

  function selectSubFilter(f: InboxFilter) {
    setLastInboxSub(f)
    setFilter(f)
    setMobileInChat(false)
  }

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

  async function toggleArchive(card: InboxCard, labelOverride?: string) {
    const nextArch = !card.archived
    if (nextArch) advanceAfterRemove(card.id)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, archived: nextArch, unread: false, snoozedUntil: null } : c))
    await markInbox(card.id, { archived: nextArch, unread: false })
    if (nextArch) {
      const match = (card.chatTitle || card.headline || '').trim()
      showToast({
        label: labelOverride || 'Archived',
        ids: [card.id],
        patch: { archived: false, unread: true },
        learn: match ? { match, action: 'archive' } : undefined,
      })
    } else {
      showToast({ label: 'Moved back to Inbox', ids: [], patch: {} })
    }
    await load()
  }

  async function snoozeUntilMs(card: InboxCard, until: number, label: string) {
    setSnoozeTarget(null)
    advanceAfterRemove(card.id)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, snoozedUntil: until, archived: false, unread: false } : c))
    await markInbox(card.id, { snoozedUntil: until })
    showToast({ label, ids: [card.id], patch: { snoozedUntil: null, unread: true } })
    await load()
  }

  async function snooze(card: InboxCard, preset: SnoozePreset) {
    const names: Record<SnoozePreset, string> = {
      '4h': 'Snoozed +4h', evening: 'Snoozed to 6pm', tomorrow: 'Snoozed to tomorrow 8am',
      weekend: 'Snoozed to weekend', week: 'Snoozed to next week', month: 'Snoozed 1 month', someday: 'Snoozed to Someday',
    }
    await snoozeUntilMs(card, computeSnoozeUntil(preset), names[preset])
  }

  async function handleMoveList(card: InboxCard, bucket: 'read' | 'buy' | 'watch', always: boolean) {
    setListTarget(null)
    advanceAfterRemove(card.id)
    await moveInboxToList(card.id, bucket)
    if (always && (card.chatTitle || card.headline)) {
      await addAutoSwipeRule({ match: card.chatTitle || card.headline, action: `list_${bucket}` as AutoSwipeAction, applyExisting: true })
    }
    showToast({
      label: `Moved to ${bucket.toUpperCase()}${always ? ' · Auto-Swipe saved' : ''}`,
      ids: [card.id],
      patch: { archived: false, unread: true },
    })
    await load()
  }

  async function sendSingleHuh(card: InboxCard) {
    setListTarget(null)
    await replyInbox(card.id, 'huh', true)
    showToast({ label: `Sent “huh” to ${card.chatTitle || card.headline}`, ids: [], patch: {} })
    await load()
  }

  async function handleSweep(scope: 'updates' | 'older_than' | 'source' | 'all_active', label: string, source?: string) {
    const res = await bulkMarkInbox({ scope, olderThanHours: 72, source, patch: { archived: true } })
    setZeroOpen(false)
    if (res.count > 0) {
      showToast({ label: `${label} (${res.count})`, ids: res.ids, patch: { archived: false, unread: true } })
    }
    await load()
  }

  async function learnFromToast() {
    const u = undo()
    if (!u?.learn) return
    const res = await addAutoSwipeRule({ match: u.learn.match, action: u.learn.action, applyExisting: true })
    showToast({ label: `Auto-Swipe saved for “${u.learn.match.slice(0, 22)}” (${res.appliedCount} swept)`, ids: [], patch: {} })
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
    } finally { setHuhBusy(false) }
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target) || fullscreen() || snoozeTarget() || listTarget() || zeroOpen()) return
      if (e.key === 'z' && undo()?.ids.length) { e.preventDefault(); void runUndo(); return }
      const list = visible()
      if (!list.length) return
      const curIdx = Math.max(0, list.findIndex(c => c.id === selectedCard()?.id))
      const cur = list[curIdx]
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); setSelectedId(list[Math.min(list.length - 1, curIdx + 1)].id) }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedId(list[Math.max(0, curIdx - 1)].id) }
      else if (e.key === 'e' && cur) { e.preventDefault(); void toggleArchive(cur) }
      else if (e.key === 's' && cur && !cur.archived) { e.preventDefault(); setSnoozeTarget(cur) }
      else if (e.key === 'l' && cur && !cur.archived) { e.preventDefault(); setListTarget(cur) }
      else if (e.key === 'r' && cur) { e.preventDefault(); setMobileInChat(true); queueMicrotask(() => focusReplyFn?.()) }
      else if (e.key === 'o' && cur?.sessionId) { e.preventDefault(); props.onOpenChat(cur.sessionId) }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => { window.removeEventListener('keydown', onKey); clearTimeout(undoTimer) })
  })

  const subTabs: Array<{ id: InboxFilter; label: string; count?: () => number }> = [
    { id: 'all', label: 'All', count: () => counts().action + counts().updates },
    { id: 'action', label: 'Needs you', count: () => counts().action },
    { id: 'chat', label: 'Chats', count: () => counts().chat },
    { id: 'email', label: 'Email', count: () => counts().email },
    { id: 'updates', label: 'Updates', count: () => counts().updates },
  ]

  return (
    <div class={`inbox-imsg ${mobileInChat() ? 'in-chat' : ''}`}>
      <aside class="imsg-rail">
        <div class="imsg-rail-top">
          {/* Mailbox iconic 3-way top switcher: Snoozed | Inbox | Archive */}
          <div class="imsg-mb-nav" role="tablist" aria-label="Mailbox view">
            <button type="button" role="tab" aria-selected={filter() === 'snoozed'} class={`imsg-mb-seg ${filter() === 'snoozed' ? 'on snooze' : ''}`} onClick={() => switchTopMode('snoozed')}>
              ⏰ Snoozed <Show when={counts().snoozed > 0}><span class="imsg-mb-cnt">{counts().snoozed}</span></Show>
            </button>
            <button type="button" role="tab" aria-selected={isInboxBucket()} class={`imsg-mb-seg ${isInboxBucket() ? 'on inbox' : ''}`} onClick={() => switchTopMode('inbox')}>
              📥 Inbox <Show when={counts().action + counts().updates > 0}><span class="imsg-mb-cnt">{counts().action + counts().updates}</span></Show>
            </button>
            <button type="button" role="tab" aria-selected={filter() === 'done'} class={`imsg-mb-seg ${filter() === 'done' ? 'on arch' : ''}`} onClick={() => switchTopMode('done')}>
              ✓ Archive
            </button>
          </div>

          <div class="imsg-head-bar">
            <button type="button" class="imsg-btn" title="Help me get to zero & Auto-Swipe rules" onClick={() => setZeroOpen(true)}>🧹 Zero</button>
            <button type="button" class="imsg-btn warn" disabled={huhBusy()} onClick={() => void handleHuhAll()}>
              {huhBusy() ? 'Pinging…' : '⚡ HUH All'}
            </button>
            <button type="button" class="imsg-btn pri" style={{ 'margin-left': 'auto' }} onClick={() => { setRouterOpen(v => !v); setMobileInChat(true) }}>
              ✎ New
            </button>
          </div>

          <div class="imsg-search">
            <span aria-hidden="true">⌕</span>
            <input placeholder="Search threads, emails, agents…" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
          </div>

          <Show when={isInboxBucket()}>
            <div class="imsg-filters" role="tablist">
              <For each={subTabs}>{(t) => (
                <button type="button" role="tab" aria-selected={filter() === t.id} class={`imsg-tab ${filter() === t.id ? 'on' : ''}`} onClick={() => selectSubFilter(t.id)}>
                  {t.label}
                  <Show when={t.count && t.count() > 0}><span class="imsg-tab-num">{t.count!()}</span></Show>
                </button>
              )}</For>
            </div>
          </Show>
        </div>

        <div class="imsg-list">
          <For each={visible()} fallback={
            <div class="imsg-zero" data-testid="inbox-zero">
              <svg class="imsg-zero-art" viewBox="0 0 200 120" aria-hidden="true">
                <defs><linearGradient id="zeroSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#bae6fd" /><stop offset="100%" stop-color="#fef3c7" /></linearGradient></defs>
                <rect width="200" height="120" rx="18" fill="url(#zeroSky)" />
                <circle cx="148" cy="36" r="14" fill="#fbbf24" />
                <path d="M0 96 L58 54 L106 86 L150 48 L200 90 L200 120 L0 120 Z" fill="#0f766e" opacity="0.22" />
                <path d="M0 104 L76 68 L138 96 L200 76 L200 120 L0 120 Z" fill="#0f766e" opacity="0.38" />
                <circle cx="100" cy="64" r="18" fill="#ffffff" />
                <path d="M92 64 L98 70 L109 58" stroke="#16a34a" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <strong>{filter() === 'done' ? 'No archived threads' : filter() === 'snoozed' ? 'Nothing snoozed' : 'You’re at Inbox Zero'}</strong>
              <span>{filter() === 'done' ? 'Swipe right on any thread to archive it here.' : 'Clear skies. Tap ✎ New to start something.'}</span>
            </div>
          }>{(card, idx) => (
            <InboxSwipeRow
              card={card}
              index={idx()}
              selected={selectedCard()?.id === card.id}
              filter={filter()}
              onSelect={selectCard}
              onArchive={c => void toggleArchive(c)}
              onDismiss={c => void toggleArchive(c, 'Dismissed')}
              onSnooze={c => setSnoozeTarget(c)}
              onList={c => setListTarget(c)}
            />
          )}</For>
          <Show when={visible().length > 0}>
            <div class="imsg-swipe-hint">Swipe → ✓ Archive / ✕ Dismiss · Swipe ← ⏰ Snooze / ☰ Lists</div>
          </Show>
        </div>
      </aside>

      <section class="imsg-main">
        <InboxRouterDrawer open={routerOpen()} onClose={() => setRouterOpen(false)} onRouted={() => void load()} onOpenChat={props.onOpenChat} />
        <Show when={selectedCard()} fallback={
          <div class="imsg-empty-stage">
            <button type="button" class="imsg-back" aria-label="Back to list" onClick={() => setMobileInChat(false)}>‹</button>
            <strong>Inbox Zero ✓</strong>
            <span>Select a thread or tap ✎ New to send a routed message.</span>
          </div>
        }>{(card) => (
          <InboxThreadPane
            card={card()}
            onBack={() => setMobileInChat(false)}
            onOpenChat={props.onOpenChat}
            onFullscreen={(c, att) => setFullscreen({ card: c, attachment: att })}
            onArchive={c => toggleArchive(c)}
            onRequestSnooze={c => setSnoozeTarget(c)}
            onRequestList={c => setListTarget(c)}
            onReload={load}
            onFocusRef={fn => { focusReplyFn = fn }}
          />
        )}</Show>
      </section>

      <InboxSnoozeModal
        card={snoozeTarget()}
        onPick={(c, preset) => void snooze(c, preset)}
        onPickCustom={(c, ms) => void snoozeUntilMs(c, ms, 'Snoozed to custom time')}
        onClose={() => setSnoozeTarget(null)}
      />
      <InboxListModal
        card={listTarget()}
        onMoveList={(c, bucket, always) => void handleMoveList(c, bucket, always)}
        onSendHuh={c => void sendSingleHuh(c)}
        onClose={() => setListTarget(null)}
      />
      <InboxZeroHelperModal
        open={zeroOpen()}
        counts={counts()}
        staleCount={staleCount()}
        onSweep={handleSweep}
        onRulesChanged={load}
        onClose={() => setZeroOpen(false)}
      />
      <Show when={fullscreen()}>{(fs) => (
        <InboxFullscreenModal card={fs().card} attachment={fs().attachment} onClose={() => setFullscreen(null)} />
      )}</Show>

      <Show when={undo()}>{(u) => (
        <div class="inbox-toast" role="status">
          <span>{u().label}</span>
          <Show when={u().learn}>
            <button type="button" class="imsg-btn warn" onClick={() => void learnFromToast()}>Always?</button>
          </Show>
          <Show when={u().ids.length > 0}>
            <button type="button" class="imsg-btn pri" onClick={() => void runUndo()}>Undo</button>
          </Show>
        </div>
      )}</Show>
    </div>
  )
}
