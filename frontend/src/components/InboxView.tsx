import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import {
  addAutoSwipeRule, bulkMarkInbox, fetchInbox, fetchInboxTabs, huhAllInbox, markInbox,
  moveInboxToList, replyInbox,
  type AutoSwipeAction, type InboxAttachment, type InboxAutoTab, type InboxCard,
  type InboxCounts, type InboxVoiceResult,
} from '../api'
import {
  computeSnoozeUntil, countStaleActive, filterInboxCards,
  type InboxFilter, type SnoozePreset,
} from '../lib/inboxTriage'
import { InboxHotMicBar } from './InboxHotMicBar'
import { InboxListModal, InboxZeroHelperModal, InboxZeroState } from './InboxMailboxModals'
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
  const [autoTabs, setAutoTabs] = createSignal<InboxAutoTab[]>([])
  const [activeTabId, setActiveTabId] = createSignal<string>('all')
  const [tabsBusy, setTabsBusy] = createSignal(false)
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

  let listScrollRef: HTMLDivElement | undefined
  let focusReplyFn: (() => void) | null = null
  let undoTimer: ReturnType<typeof setTimeout> | undefined

  function getVisibleCardIds(): string[] {
    if (!listScrollRef) return visible().slice(0, 8).map(c => c.id)
    const box = listScrollRef.getBoundingClientRect()
    const nodes = listScrollRef.querySelectorAll<HTMLElement>('[data-card-id]')
    const out: string[] = []
    for (const el of nodes) {
      const r = el.getBoundingClientRect()
      if (r.bottom > box.top + 8 && r.top < box.bottom - 8) {
        const id = el.dataset.cardId
        if (id) out.push(id)
      }
    }
    return out.length ? out : visible().slice(0, 8).map(c => c.id)
  }

  const isInboxBucket = () => filter() !== 'snoozed' && filter() !== 'done'
  const staleCount = createMemo(() => countStaleActive(cards(), 72))
  const activeAutoTab = createMemo(() => autoTabs().find(t => t.id === activeTabId()) || null)

  const visible = createMemo(() => {
    let base = filterInboxCards(cards(), filter())
    if (isInboxBucket() && activeTabId() !== 'all') {
      const tab = activeAutoTab()
      if (tab) {
        const set = new Set(tab.cardIds)
        base = base.filter(c => set.has(c.id))
      }
    }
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

  async function loadTabs(force = false) {
    setTabsBusy(true)
    try {
      const res = await fetchInboxTabs(force)
      setAutoTabs(res.tabs || [])
      if (activeTabId() !== 'all' && !(res.tabs || []).some(t => t.id === activeTabId())) {
        setActiveTabId('all')
      }
    } catch (err: any) {
      console.warn('[inbox] tabs failed:', err?.message || err)
    } finally { setTabsBusy(false) }
  }

  async function load(refreshTabs = true) {
    try {
      const res = await fetchInbox(filter() === 'done')
      setCards(res.cards)
      if (res.counts) setCounts(res.counts)
      props.onUnreadChange(res.actionCount ?? res.counts?.action ?? res.unread)
      if (refreshTabs && isInboxBucket()) void loadTabs(false)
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
    setFilter(mode === 'inbox' ? 'all' : mode)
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

  async function archiveActiveTab() {
    const tab = activeAutoTab()
    const ids = visible().map(c => c.id)
    if (!tab || !ids.length) return
    const res = await bulkMarkInbox({ ids, patch: { archived: true } })
    setActiveTabId('all')
    if (res.count > 0) {
      showToast({ label: `Archived ${tab.label} (${res.count})`, ids: res.ids, patch: { archived: false, unread: true } })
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
    if (res.count > 0) showToast({ label: `${label} (${res.count})`, ids: res.ids, patch: { archived: false, unread: true } })
    await load()
  }

  async function handleVoiceExecuted(res: InboxVoiceResult) {
    if (res.openCardId) {
      setSelectedId(res.openCardId)
      setMobileInChat(true)
    }
    await load()
  }

  async function undoByIds(ids: string[]) {
    if (!ids.length) return
    await bulkMarkInbox({ ids, patch: { archived: false, snoozedUntil: null, unread: true } })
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

  return (
    <div class={`inbox-imsg ${mobileInChat() ? 'in-chat' : ''}`}>
      <aside class="imsg-rail">
        <div class="imsg-rail-top">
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
            <input placeholder="Search threads…" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
          </div>

          <Show when={isInboxBucket()}>
            <div class="imsg-filters" role="tablist" aria-label="Auto-organized topic tabs">
              <button type="button" role="tab" aria-selected={activeTabId() === 'all'} class={`imsg-tab ${activeTabId() === 'all' ? 'on' : ''}`} onClick={() => setActiveTabId('all')}>
                All <Show when={counts().action + counts().updates > 0}><span class="imsg-tab-num">{counts().action + counts().updates}</span></Show>
              </button>
              <For each={autoTabs()}>{(t) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTabId() === t.id}
                  class={`imsg-tab ${activeTabId() === t.id ? 'on' : ''} ${t.isNoise ? 'noise' : ''}`}
                  onClick={() => setActiveTabId(t.id)}
                >
                  <span>{t.emoji} {t.label}</span>
                  <span class="imsg-tab-num">{t.cardIds.length}</span>
                </button>
              )}</For>
              <button type="button" class="imsg-tab" title="Re-group tabs with AI" disabled={tabsBusy()} onClick={() => void loadTabs(true)}>
                {tabsBusy() ? '…' : '↻'}
              </button>
            </div>
          </Show>
        </div>

        <Show when={isInboxBucket() && activeAutoTab() && visible().length > 0}>
          <div class="imsg-tab-sweep">
            <span>{activeAutoTab()!.emoji} <strong>{activeAutoTab()!.label}</strong> ({visible().length})</span>
            <button type="button" class="imsg-sweep-btn" onClick={() => void archiveActiveTab()}>
              ✓ Archive all {visible().length}
            </button>
          </div>
        </Show>

        <div class="imsg-list" ref={listScrollRef}>
          <For each={visible()} fallback={<InboxZeroState filter={filter()} />}>{(card, idx) => (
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
        </div>

        <InboxHotMicBar
          selectedCardId={selectedCard()?.id || null}
          activeTabLabel={activeAutoTab()?.label || (filter() === 'snoozed' ? 'Snoozed' : filter() === 'done' ? 'Archive' : 'All')}
          getVisibleCardIds={getVisibleCardIds}
          onExecuted={handleVoiceExecuted}
          onUndoIds={undoByIds}
        />
      </aside>

      <section class="imsg-main">
        <InboxRouterDrawer open={routerOpen()} onClose={() => setRouterOpen(false)} onRouted={() => void load()} onOpenChat={props.onOpenChat} />
        <Show when={selectedCard()} fallback={
          <div class="imsg-empty-stage">
            <button type="button" class="imsg-back" aria-label="Back to list" onClick={() => setMobileInChat(false)}>‹</button>
            <strong>Inbox Zero ✓</strong>
            <span>Select a thread or tap 🎙 Talk to command your Inbox.</span>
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
            onReload={() => load()}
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
        onRulesChanged={() => load()}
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
