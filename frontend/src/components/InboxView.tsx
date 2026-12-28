import { plainLabel, topicIcon } from '../lib/plainLabel'
import { glide } from '../lib/glide'
import { Count, Icon } from './Icon'
import { createInboxClock } from '../lib/inboxClock'
import { For, Show, createSignal, onCleanup, onMount } from 'solid-js'
import {
  bulkMarkInbox, huhAllInbox, markInbox, replyInbox, runInboxCopilot, sendInboxCopilotFeedback,
  type InboxAttachment, type InboxCard, type InboxVoiceResult,
} from '../api'
import { createMailbox } from '../lib/inboxMailbox'
import {
  collectVisibleCardIds, computeSnoozeUntil, isEditableTarget, SNOOZE_PRESET_LABELS, type SnoozePreset,
} from '../lib/inboxTriage'
import { InboxHotMicBar } from './InboxHotMicBar'
import { InboxZeroHelperModal, InboxZeroState } from './InboxMailboxModals'
import { InboxFullscreenModal } from './InboxRichCard'
import { InboxRouterDrawer } from './InboxRouterDrawer'
import { InboxSnoozeModal } from './InboxSnoozeModal'
import { InboxSwipeRow } from './InboxSwipeRow'
import { InboxThreadPane } from './InboxThreadPane'

type UndoEntry = {
  label: string
  ids: string[]
  patch: { archived?: boolean; unread?: boolean; snoozedUntil?: number | null }
}

export function InboxView(props: {
  refreshTick: number
  onOpenChat: (id: string) => void
  onUnreadChange: (n: number) => void
}) {
  const {
    counts, filter, setFilter, isInboxBucket, query, setQuery, visible, setCards, staleCount,
    activeAutoTab, activeTabId, setActiveTabId, liveAutoTabs, tabsBusy, loadTabs, load, obviousArchives,
    selectedCard, setSelectedId, selectCard, mobileInChat, setMobileInChat, switchTopMode, advanceAfterRemove,
    copilot, setCopilot,
  } = createMailbox(props)
  const [routerOpen, setRouterOpen] = createSignal(false)
  const [zeroOpen, setZeroOpen] = createSignal(false)
  const [snoozeTarget, setSnoozeTarget] = createSignal<InboxCard | null>(null)
  const [huhBusy, setHuhBusy] = createSignal(false)
  const [undo, setUndo] = createSignal<UndoEntry | null>(null)
  const [fullscreen, setFullscreen] = createSignal<{ card: InboxCard; attachment?: InboxAttachment | null } | null>(null)

  let listScrollRef: HTMLDivElement | undefined
  let focusReplyFn: (() => void) | null = null
  let undoTimer: ReturnType<typeof setTimeout> | undefined

  const getVisibleCardIds = () => collectVisibleCardIds(listScrollRef, visible())

  const rowTime = createInboxClock(() => visible().some(c => c.liveActivity?.working))

  function showToast(entry: UndoEntry) {
    clearTimeout(undoTimer)
    setUndo(entry)
    undoTimer = setTimeout(() => setUndo(null), 7000)
  }

  async function toggleArchive(card: InboxCard, labelOverride?: string) {
    const nextArch = !card.archived
    if (nextArch) advanceAfterRemove(card.id)
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, archived: nextArch, unread: false, snoozedUntil: null } : c))
    await markInbox(card.id, { archived: nextArch, unread: false })
    if (nextArch) {
      showToast({ label: labelOverride || 'Archived', ids: [card.id], patch: { archived: false, unread: true } })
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
    await snoozeUntilMs(card, computeSnoozeUntil(preset), SNOOZE_PRESET_LABELS[preset])
  }

  async function sendSingleHuh(card: InboxCard) {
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
    if (res.switchTabId) {
      setFilter('all')
      setActiveTabId(res.switchTabId)
      setMobileInChat(false)
    }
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

  async function triggerCopilot(force = false) {
    try {
      const st = await runInboxCopilot({ force })
      setCopilot(st)
      showToast({ label: st.started ? 'Gemini Co-Pilot prepping your cards…' : 'Gemini Co-Pilot already running…', ids: [], patch: {} })
    } catch (err: any) {
      showToast({ label: err?.message || 'Co-Pilot failed to start', ids: [], patch: {} })
    }
  }

  async function applySuggestion(card: InboxCard) {
    const sug = card.suggestion
    if (!sug) return
    void sendInboxCopilotFeedback({
      cardId: card.id,
      cardTitle: card.chatTitle || card.headline,
      suggestedAction: sug.action,
      userAction: sug.action,
      accepted: true,
    }).catch(() => {})
    if (sug.action === 'archive') { await toggleArchive(card, 'Archived (Co-Pilot)'); return }
    if (sug.action === 'snooze') { await snooze(card, (sug.snoozePreset || 'weekend') as SnoozePreset); return }
    if (sug.action === 'huh') { await sendSingleHuh(card); return }
    if (sug.action === 'reply') { selectCard(card); return }
  }

  async function dismissSuggestion(card: InboxCard) {
    const sug = card.suggestion
    if (!sug) return
    setCards(prev => prev.map(c => c.id === card.id ? { ...c, suggestion: null } : c))
    await markInbox(card.id, { suggestion: null })
    void sendInboxCopilotFeedback({
      cardId: card.id,
      cardTitle: card.chatTitle || card.headline,
      suggestedAction: sug.action,
      userAction: 'dismiss',
      accepted: false,
    }).catch(() => {})
  }

  async function approveObviousArchives() {
    const batch = obviousArchives()
    if (!batch.length) return
    const ids = batch.map(c => c.id)
    const res = await bulkMarkInbox({ ids, patch: { archived: true } })
    for (const c of batch.slice(0, 10)) {
      void sendInboxCopilotFeedback({
        cardId: c.id, cardTitle: c.chatTitle || c.headline,
        suggestedAction: 'archive', userAction: 'archive', accepted: true,
      }).catch(() => {})
    }
    if (res.count > 0) {
      showToast({ label: `Archived ${res.count} obvious items`, ids: res.ids, patch: { archived: false, unread: true } })
    }
    await load()
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (mailboxes.closest('[hidden]')) return
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target) || fullscreen() || snoozeTarget() || zeroOpen()) return
      if (e.key === 'z' && undo()?.ids.length) { e.preventDefault(); void runUndo(); return }
      const list = visible()
      if (!list.length) return
      const curIdx = Math.max(0, list.findIndex(c => c.id === selectedCard()?.id))
      const cur = list[curIdx]
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); setSelectedId(list[Math.min(list.length - 1, curIdx + 1)].id) }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedId(list[Math.max(0, curIdx - 1)].id) }
      else if (e.key === 'e' && cur) { e.preventDefault(); void toggleArchive(cur) }
      else if (e.key === 's' && cur && !cur.archived) { e.preventDefault(); setSnoozeTarget(cur) }
      else if (e.key === 'r' && cur) { e.preventDefault(); setMobileInChat(true); queueMicrotask(() => focusReplyFn?.()) }
      else if (e.key === 'o' && cur?.sessionId) { e.preventDefault(); props.onOpenChat(cur.sessionId) }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => { window.removeEventListener('keydown', onKey); clearTimeout(undoTimer) })
  })

  let mailboxes!: HTMLDivElement
  glide(() => mailboxes, '.imsg-mb-seg.on')

  return (
    <div class={`inbox-imsg ${mobileInChat() ? 'in-chat' : ''}`}>
      <aside class="imsg-rail">
        <div class="imsg-rail-top">
          <div class="imsg-mb-nav" ref={mailboxes} role="tablist" aria-label="Mailbox view">
            <button type="button" role="tab" aria-selected={filter() === 'snoozed'} class={`imsg-mb-seg ${filter() === 'snoozed' ? 'on snooze' : ''}`} onClick={() => switchTopMode('snoozed')}>
              <Icon name="alarm" size={16}/>Snoozed<Show when={counts().snoozed > 0}><Count n={counts().snoozed}/></Show>
            </button>
            <button type="button" role="tab" aria-selected={isInboxBucket()} class={`imsg-mb-seg ${isInboxBucket() ? 'on inbox' : ''}`} onClick={() => switchTopMode('inbox')}>
              <Icon name="inbox" size={16}/>Inbox<Show when={counts().action + counts().updates > 0}><Count n={counts().action + counts().updates}/></Show>
            </button>
            <button type="button" role="tab" aria-selected={filter() === 'done'} class={`imsg-mb-seg ${filter() === 'done' ? 'on arch' : ''}`} onClick={() => switchTopMode('done')}>
              <Icon name="archive" size={16}/>Archive
            </button>
          </div>

          <div class="imsg-head-bar">
            <button type="button" class="imsg-btn" title="Help me get to zero" onClick={() => setZeroOpen(true)}><Icon name="sweep" size={16}/>Zero</button>
            <button type="button" class="imsg-btn" title="Have Gemini prep suggested moves for open cards" disabled={Boolean(copilot()?.running)} onClick={() => void triggerCopilot(false)}>
              <Icon name="sparkles" size={16} class={copilot()?.running ? 'pulse' : ''}/>{copilot()?.running ? 'Prepping…' : 'Prep'}
            </button>
            <button type="button" class="imsg-btn warn" disabled={huhBusy()} onClick={() => void handleHuhAll()}>
              <Icon name="zap" size={16}/>{huhBusy() ? 'Pinging…' : 'HUH All'}
            </button>
            <button type="button" class="imsg-btn pri imsg-new" onClick={() => { setRouterOpen(v => !v); setMobileInChat(true) }}>
              <Icon name="compose" size={16}/>New
            </button>
          </div>

          <div class="imsg-search">
            <Icon name="search" size={17}/>
            <input placeholder="Search threads…" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
          </div>

          <Show when={isInboxBucket()}>
            <div class="imsg-filters" role="tablist" aria-label="Auto-organized topic tabs">
              <button type="button" role="tab" aria-selected={activeTabId() === 'all'} class={`imsg-tab ${activeTabId() === 'all' ? 'on' : ''}`} onClick={() => setActiveTabId('all')}>
                All<Show when={counts().action + counts().updates > 0}><Count n={counts().action + counts().updates}/></Show>
              </button>
              <For each={liveAutoTabs()}>{(t) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTabId() === t.id}
                  class={`imsg-tab ${activeTabId() === t.id ? 'on' : ''} ${t.isNoise ? 'noise' : ''}`}
                  onClick={() => setActiveTabId(t.id)}
                >
                  <Icon name={topicIcon(t.label)} size={15}/>{plainLabel(t.label)}
                  <Count n={t.cardIds.length}/>
                </button>
              )}</For>
              <button type="button" class="imsg-tab" title="Re-group tabs with AI" aria-label="Re-group tabs with AI" disabled={tabsBusy()} onClick={() => void loadTabs(true)}>
                <Icon name="refresh" size={15} class={tabsBusy() ? 'spin' : ''}/>
              </button>
            </div>
          </Show>
        </div>

        <Show when={isInboxBucket() && obviousArchives().length > 0}>
          <div class="imsg-copilot-banner" data-testid="copilot-bulk-bar">
            <span><Icon name="sparkles" size={15}/><strong>{obviousArchives().length}</strong> look safe to archive</span>
            <button type="button" class="imsg-sweep-btn" onClick={() => void approveObviousArchives()}>
              <Icon name="check" size={15}/>Archive {obviousArchives().length}
            </button>
          </div>
        </Show>

        <Show when={isInboxBucket() && activeAutoTab() && visible().length > 0}>
          <div class="imsg-tab-sweep">
            <span><Icon name={topicIcon(activeAutoTab()!.label)} size={15}/><strong>{plainLabel(activeAutoTab()!.label)}</strong><Count n={visible().length}/></span>
            <button type="button" class="imsg-sweep-btn" onClick={() => void archiveActiveTab()}>
              <Icon name="check" size={15}/>Archive all {visible().length}
            </button>
          </div>
        </Show>

        <div class="imsg-list" ref={listScrollRef}>
          <For each={visible()} fallback={<InboxZeroState filter={filter()} />}>{(card, idx) => (
            <InboxSwipeRow
              now={rowTime()}
              card={card}
              index={idx()}
              selected={selectedCard()?.id === card.id}
              filter={filter()}
              onSelect={selectCard}
              onArchive={c => void toggleArchive(c)}
              onDismiss={c => void toggleArchive(c, 'Dismissed')}
              onSnooze={c => setSnoozeTarget(c)}
              onApplySuggestion={c => void applySuggestion(c)}
            />
          )}</For>
        </div>

        <InboxHotMicBar
          selectedCardId={selectedCard()?.id || null}
          selectedCardTitle={selectedCard()?.chatTitle || selectedCard()?.headline || ''}
          activeTabLabel={activeAutoTab()?.label || (filter() === 'snoozed' ? 'Snoozed' : filter() === 'done' ? 'Archive' : 'All')}
          getVisibleCardIds={getVisibleCardIds}
          onExecuted={handleVoiceExecuted}
          onUndoIds={undoByIds}
        />
      </aside>

      <section class="imsg-main">
        <InboxRouterDrawer open={routerOpen()} onClose={() => setRouterOpen(false)} onRouted={() => void load()} onOpenChat={props.onOpenChat} />
        <Show when={selectedCard()?.id} keyed fallback={
          <div class="imsg-empty-stage">
            <button type="button" class="imsg-back" aria-label="Back to list" onClick={() => setMobileInChat(false)}><Icon name="chevron-left" size={24}/></button>
            <span class="empty-mark"><Icon name="inbox" size={30}/></span>
            <strong>Nothing selected</strong>
            <span>Pick a thread or type a command.</span>
          </div>
        }>{(_id) => {
          const current = () => selectedCard()
          return (
            <Show when={current()}>
              <InboxThreadPane
                card={current()!}
                onBack={() => setMobileInChat(false)}
                onOpenChat={props.onOpenChat}
                onFullscreen={(c, att) => setFullscreen({ card: c, attachment: att })}
                onArchive={c => toggleArchive(c)}
                onRequestSnooze={c => setSnoozeTarget(c)}
                onApplySuggestion={c => applySuggestion(c)}
                onDismissSuggestion={c => dismissSuggestion(c)}
                onReload={() => load()}
                onFocusRef={fn => { focusReplyFn = fn }}
              />
            </Show>
          )
        }}</Show>
      </section>

      <InboxSnoozeModal
        card={snoozeTarget()}
        onPick={(c, preset) => void snooze(c, preset)}
        onPickCustom={(c, ms) => void snoozeUntilMs(c, ms, 'Snoozed to custom time')}
        onClose={() => setSnoozeTarget(null)}
      />
      <InboxZeroHelperModal
        open={zeroOpen()}
        counts={counts()}
        staleCount={staleCount()}
        onSweep={handleSweep}
        onClose={() => setZeroOpen(false)}
      />
      <Show when={fullscreen()} keyed>{(fs) => (
        <InboxFullscreenModal card={fs.card} attachment={fs.attachment} onClose={() => setFullscreen(null)} />
      )}</Show>

      <Show when={undo()} keyed>{(u) => (
        <div class="inbox-toast" role="status">
          <span>{plainLabel(u.label)}</span>
          <Show when={u.ids.length > 0}>
            <button type="button" class="imsg-btn pri" onClick={() => void runUndo()}>Undo</button>
          </Show>
        </div>
      )}</Show>
    </div>
  )
}
