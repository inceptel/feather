import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import {
  addAutoSwipeRule, deleteAutoSwipeRule, fetchAutoSwipeRules,
  type AutoSwipeAction, type AutoSwipeRule, type InboxCard, type InboxCounts,
} from '../api'
import type { InboxFilter } from '../lib/inboxTriage'
import { createPresence } from '../lib/presence'
import { FeatherMark } from './FeatherMark'
import { Count, Icon } from './Icon'

const EMPTY = {
  done: { icon: 'archive', title: 'No archived threads', text: 'Swipe right on any thread to archive it here.' },
  snoozed: { icon: 'moon', title: 'Nothing snoozed', text: '' },
  other: { icon: 'check', title: 'You’re at Inbox Zero', text: '' },
} as const

export function InboxZeroState(props: { filter: InboxFilter }) {
  const view = () => props.filter === 'done' ? EMPTY.done : props.filter === 'snoozed' ? EMPTY.snoozed : EMPTY.other
  return <div class="imsg-zero" data-testid="inbox-zero">
    <div class={'zero-art zero-' + view().icon} aria-hidden="true">
      <i/><i/><span><Icon name={view().icon} size={42}/></span><FeatherMark size={34}/>
    </div>
    <strong>{view().title}</strong>
    <span>{view().text || <>All clear. Hold <Icon name="mic" size={14}/>Talk below any time.</>}</span>
  </div>
}

const ACTION_LABELS: Record<AutoSwipeAction, string> = {
  archive: 'Always Archive',
  snooze_tomorrow: 'Snooze until Tomorrow',
  snooze_weekend: 'Snooze until Weekend',
  snooze_someday: 'Snooze until Someday',
  list_read: 'Move To Read',
  list_buy: 'Move To Buy',
  list_watch: 'Move To Watch',
}

export function InboxListModal(props: {
  card: InboxCard | null
  onMoveList: (card: InboxCard, bucket: 'read' | 'buy' | 'watch', always: boolean) => void
  onSendHuh: (card: InboxCard) => void
  onClose: () => void
}) {
  const [always, setAlways] = createSignal(false)
  const { shown, closing } = createPresence(() => !!props.card, 180)
  const last = createMemo<InboxCard | null>(before => props.card || before, null)

  return (
    <Show when={shown() && last()}>{(card) => (
      <div
        class="imsg-fs-backdrop"
        classList={{ closing: closing() }}
        inert={closing()}
        role="dialog"
        aria-modal="true"
        aria-label="Move to List"
        onClick={e => { if (e.target === e.currentTarget) { setAlways(false); props.onClose() } }}
      >
        <div class="imsg-snooze-sheet">
          <div class="imsg-snooze-head">
            <div>
              <strong>Move to List</strong>
              <span>{card().chatTitle || card().headline}</span>
            </div>
            <button type="button" class="imsg-fs-close" aria-label="Close lists" onClick={() => { setAlways(false); props.onClose() }}><Icon name="close" size={18}/></button>
          </div>
          <div class="imsg-list-grid">
            <button type="button" class="imsg-list-row" onClick={() => { const a = always(); setAlways(false); props.onMoveList(card(), 'read', a) }}>
              <span><Icon name="read" size={20}/></span><div><strong>To Read</strong><small>Save to Read in Brief, then archive</small></div>
            </button>
            <button type="button" class="imsg-list-row" onClick={() => { const a = always(); setAlways(false); props.onMoveList(card(), 'buy', a) }}>
              <span><Icon name="cart" size={20}/></span><div><strong>To Buy</strong><small>Save to Buy in Brief, then archive</small></div>
            </button>
            <button type="button" class="imsg-list-row" onClick={() => { const a = always(); setAlways(false); props.onMoveList(card(), 'watch', a) }}>
              <span><Icon name="watch" size={20}/></span><div><strong>To Watch</strong><small>Save to Watch in Brief, then archive</small></div>
            </button>
            <button type="button" class="imsg-list-row huh" onClick={() => { setAlways(false); props.onSendHuh(card()) }}>
              <span><Icon name="zap" size={20}/></span><div><strong>Send “huh” check-in</strong><small>Clarify state & ready to act</small></div>
            </button>
          </div>
          <label class="imsg-autoswipe-check">
            <input type="checkbox" checked={always()} onChange={e => setAlways(e.currentTarget.checked)} />
            <span>Auto-Swipe: always do this for <strong>{(card().chatTitle || card().headline).slice(0, 32)}</strong></span>
          </label>
        </div>
      </div>
    )}</Show>
  )
}

export function InboxZeroHelperModal(props: {
  open: boolean
  counts: InboxCounts
  staleCount: number
  onSweep: (scope: 'updates' | 'older_than' | 'source' | 'all_active', label: string, source?: string) => Promise<void>
  onRulesChanged: () => Promise<void>
  onClose: () => void
}) {
  const [tab, setTab] = createSignal<'zero' | 'rules'>('zero')
  const [rules, setRules] = createSignal<AutoSwipeRule[]>([])
  const [matchInput, setMatchInput] = createSignal('')
  const [actionInput, setActionInput] = createSignal<AutoSwipeAction>('archive')
  const [busy, setBusy] = createSignal(false)
  const { shown, closing } = createPresence(() => props.open, 180)

  async function loadRules() {
    try {
      const res = await fetchAutoSwipeRules()
      setRules(res.rules)
    } catch { /* ignore */ }
  }

  createEffect(() => {
    if (props.open) void loadRules()
  })

  async function createRule(e: Event) {
    e.preventDefault()
    const m = matchInput().trim()
    if (!m || busy()) return
    setBusy(true)
    try {
      const res = await addAutoSwipeRule({ match: m, action: actionInput(), applyExisting: true })
      setRules(res.rules)
      setMatchInput('')
      await props.onRulesChanged()
    } finally { setBusy(false) }
  }

  async function removeRule(id: string) {
    const res = await deleteAutoSwipeRule(id)
    setRules(res.rules)
  }

  return (
    <Show when={shown()}>
      <div
        class="imsg-fs-backdrop"
        classList={{ closing: closing() }}
        inert={closing()}
        role="dialog"
        aria-modal="true"
        aria-label="Help me get to zero"
        onClick={e => { if (e.target === e.currentTarget) props.onClose() }}
      >
        <div class="imsg-snooze-sheet imsg-zero-sheet">
          <div class="imsg-snooze-head">
            <div>
              <strong>Help Me Get to Zero</strong>
              <span>Batch sweep or teach Auto-Swipe rules</span>
            </div>
            <button type="button" class="imsg-fs-close" aria-label="Close helper" onClick={props.onClose}><Icon name="close" size={18}/></button>
          </div>

          <div class="imsg-zero-tabs">
            <button type="button" class={tab() === 'zero' ? 'on' : ''} onClick={() => setTab('zero')}><Icon name="sweep" size={16}/>Quick Sweep</button>
            <button type="button" class={tab() === 'rules' ? 'on' : ''} onClick={() => setTab('rules')}><Icon name="repeat" size={16}/>Auto-Swipe<Count n={rules().length}/></button>
          </div>

          <Show when={tab() === 'zero'}>
            <div class="imsg-list-grid">
              <button type="button" class="imsg-list-row" disabled={props.counts.updates === 0} onClick={() => void props.onSweep('updates', 'Archived routine updates')}>
                <span><Icon name="check-all" size={20}/></span>
                <div><strong>Archive routine updates<Count n={props.counts.updates}/></strong><small>Keeps everything marked Needs you</small></div>
              </button>
              <button type="button" class="imsg-list-row" disabled={props.staleCount === 0} onClick={() => void props.onSweep('older_than', 'Archived items >3d old')}>
                <span><Icon name="calendar" size={20}/></span>
                <div><strong>Archive older than 3 days<Count n={props.staleCount}/></strong><small>Sweep stale threads with 1-tap Undo</small></div>
              </button>
              <button type="button" class="imsg-list-row" disabled={props.counts.email === 0} onClick={() => void props.onSweep('source', 'Archived all emails', 'email')}>
                <span><Icon name="mail" size={20}/></span>
                <div><strong>Archive all emails<Count n={props.counts.email}/></strong><small>Keep agent chats only</small></div>
              </button>
              <button type="button" class="imsg-list-row danger" disabled={props.counts.action + props.counts.updates === 0} onClick={() => void props.onSweep('all_active', 'Swept to Inbox Zero')}>
                <span><Icon name="sunrise" size={20}/></span>
                <div><strong>Archive everything</strong><small>Instant clean slate (Undo available)</small></div>
              </button>
            </div>
          </Show>

          <Show when={tab() === 'rules'}>
            <div class="imsg-rules-wrap">
              <form class="imsg-rule-form" onSubmit={createRule}>
                <input
                  placeholder="Sender or title (e.g. Rachio, Chase)…"
                  value={matchInput()}
                  onInput={e => setMatchInput(e.currentTarget.value)}
                />
                <select value={actionInput()} onChange={e => setActionInput(e.currentTarget.value as AutoSwipeAction)}>
                  <For each={Object.entries(ACTION_LABELS)}>{([k, lbl]) => (
                    <option value={k}>{lbl}</option>
                  )}</For>
                </select>
                <button type="submit" class="imsg-btn pri" disabled={busy()}>Add</button>
              </form>
              <div class="imsg-rules-list">
                <For each={rules()} fallback={<div class="imsg-rules-empty">No Auto-Swipe rules yet. Archive a sender and tap “Always?” or add one above.</div>}>{(r) => (
                  <div class="imsg-rule-item">
                    <div>
                      <strong>{r.match}</strong>
                      <span>{ACTION_LABELS[r.action] || r.action}{r.hits ? ` · ${r.hits} hit${r.hits === 1 ? '' : 's'}` : ''}</span>
                    </div>
                    <button type="button" class="imsg-mini-act" aria-label="Delete rule" onClick={() => void removeRule(r.id)}><Icon name="close" size={18}/></button>
                  </div>
                )}</For>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  )
}
