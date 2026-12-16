import { For, Show, createEffect, createSignal } from 'solid-js'
import {
  addAutoSwipeRule, deleteAutoSwipeRule, fetchAutoSwipeRules,
  type AutoSwipeAction, type AutoSwipeRule, type InboxCard, type InboxCounts,
} from '../api'

const ACTION_LABELS: Record<AutoSwipeAction, string> = {
  archive: 'Always Archive',
  snooze_tomorrow: 'Snooze → Tomorrow',
  snooze_weekend: 'Snooze → Weekend',
  snooze_someday: 'Snooze → Someday',
  list_read: 'Move → To Read',
  list_buy: 'Move → To Buy',
  list_watch: 'Move → To Watch',
}

export function InboxListModal(props: {
  card: InboxCard | null
  onMoveList: (card: InboxCard, bucket: 'read' | 'buy' | 'watch', always: boolean) => void
  onSendHuh: (card: InboxCard) => void
  onClose: () => void
}) {
  const [always, setAlways] = createSignal(false)

  return (
    <Show when={props.card}>{(card) => (
      <div
        class="imsg-fs-backdrop"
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
            <button type="button" class="imsg-fs-close" aria-label="Close lists" onClick={() => { setAlways(false); props.onClose() }}>×</button>
          </div>
          <div class="imsg-list-grid">
            <button type="button" class="imsg-list-row" onClick={() => { const a = always(); setAlways(false); props.onMoveList(card(), 'read', a) }}>
              <span>📖</span><div><strong>To Read</strong><small>Save to Brief → Read & archive</small></div>
            </button>
            <button type="button" class="imsg-list-row" onClick={() => { const a = always(); setAlways(false); props.onMoveList(card(), 'buy', a) }}>
              <span>🛒</span><div><strong>To Buy</strong><small>Save to Brief → Buy & archive</small></div>
            </button>
            <button type="button" class="imsg-list-row" onClick={() => { const a = always(); setAlways(false); props.onMoveList(card(), 'watch', a) }}>
              <span>🎬</span><div><strong>To Watch</strong><small>Save to Brief → Watch & archive</small></div>
            </button>
            <button type="button" class="imsg-list-row huh" onClick={() => { setAlways(false); props.onSendHuh(card()) }}>
              <span>⚡</span><div><strong>Send “huh” check-in</strong><small>Clarify state & ready to act</small></div>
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
    <Show when={props.open}>
      <div
        class="imsg-fs-backdrop"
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
            <button type="button" class="imsg-fs-close" aria-label="Close helper" onClick={props.onClose}>×</button>
          </div>

          <div class="imsg-zero-tabs">
            <button type="button" class={tab() === 'zero' ? 'on' : ''} onClick={() => setTab('zero')}>🧹 Quick Sweep</button>
            <button type="button" class={tab() === 'rules' ? 'on' : ''} onClick={() => setTab('rules')}>⚡ Auto-Swipe ({rules().length})</button>
          </div>

          <Show when={tab() === 'zero'}>
            <div class="imsg-list-grid">
              <button type="button" class="imsg-list-row" disabled={props.counts.updates === 0} onClick={() => void props.onSweep('updates', 'Archived routine updates')}>
                <span>✓</span>
                <div><strong>Archive routine Updates ({props.counts.updates})</strong><small>Keeps everything marked Needs you</small></div>
              </button>
              <button type="button" class="imsg-list-row" disabled={props.staleCount === 0} onClick={() => void props.onSweep('older_than', 'Archived items >3d old')}>
                <span>🗓️</span>
                <div><strong>Archive older than 3 days ({props.staleCount})</strong><small>Sweep stale threads with 1-tap Undo</small></div>
              </button>
              <button type="button" class="imsg-list-row" disabled={props.counts.email === 0} onClick={() => void props.onSweep('source', 'Archived all emails', 'email')}>
                <span>✉️</span>
                <div><strong>Archive all Emails ({props.counts.email})</strong><small>Keep agent chats only</small></div>
              </button>
              <button type="button" class="imsg-list-row danger" disabled={props.counts.action + props.counts.updates === 0} onClick={() => void props.onSweep('all_active', 'Swept to Inbox Zero')}>
                <span>🌅</span>
                <div><strong>Archive everything → Inbox Zero</strong><small>Instant clean slate (Undo available)</small></div>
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
                    <button type="button" class="imsg-mini-act" aria-label="Delete rule" onClick={() => void removeRule(r.id)}>×</button>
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
