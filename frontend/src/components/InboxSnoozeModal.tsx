import { For, Show, createSignal } from 'solid-js'
import type { InboxCard } from '../api'
import type { SnoozePreset } from '../lib/inboxTriage'

const SNOOZE_OPTIONS: Array<{ preset: SnoozePreset; icon: string; label: string; sub: string }> = [
  { preset: '4h', icon: '☕', label: 'Later Today', sub: '+4 hours' },
  { preset: 'evening', icon: '🌙', label: 'This Evening', sub: '6:00 PM' },
  { preset: 'tomorrow', icon: '☀️', label: 'Tomorrow', sub: '8:00 AM' },
  { preset: 'weekend', icon: '🏖️', label: 'This Weekend', sub: 'Sat 9:00 AM' },
  { preset: 'week', icon: '📅', label: 'Next Week', sub: 'Mon 8:00 AM' },
  { preset: 'month', icon: '🗓️', label: 'In a Month', sub: '+30 days' },
  { preset: 'someday', icon: '☁️', label: 'Someday', sub: 'No deadline' },
]

export function InboxSnoozeModal(props: {
  card: InboxCard | null
  onPick: (card: InboxCard, preset: SnoozePreset) => void
  onPickCustom: (card: InboxCard, untilMs: number) => void
  onClose: () => void
}) {
  const [customOpen, setCustomOpen] = createSignal(false)
  const [customVal, setCustomVal] = createSignal('')

  function submitCustom(card: InboxCard) {
    const ms = Date.parse(customVal())
    if (!Number.isFinite(ms) || ms <= Date.now()) return
    setCustomOpen(false)
    setCustomVal('')
    props.onPickCustom(card, ms)
  }

  return (
    <Show when={props.card}>{(card) => (
      <div
        class="imsg-fs-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Snooze until"
        onClick={e => { if (e.target === e.currentTarget) { setCustomOpen(false); props.onClose() } }}
      >
        <div class="imsg-snooze-sheet">
          <div class="imsg-snooze-head">
            <div>
              <strong>Snooze until…</strong>
              <span>{card().chatTitle || card().headline}</span>
            </div>
            <button type="button" class="imsg-fs-close" aria-label="Cancel snooze" onClick={() => { setCustomOpen(false); props.onClose() }}>×</button>
          </div>
          <div class="imsg-snooze-grid">
            <For each={SNOOZE_OPTIONS}>{(opt) => (
              <button
                type="button"
                class="imsg-snooze-tile"
                onClick={() => { setCustomOpen(false); props.onPick(card(), opt.preset) }}
              >
                <span class="imsg-snooze-ic" aria-hidden="true">{opt.icon}</span>
                <strong>{opt.label}</strong>
                <span>{opt.sub}</span>
              </button>
            )}</For>
            <button
              type="button"
              class={`imsg-snooze-tile ${customOpen() ? 'on' : ''}`}
              onClick={() => setCustomOpen(v => !v)}
            >
              <span class="imsg-snooze-ic" aria-hidden="true">🕒</span>
              <strong>Pick Date</strong>
              <span>Custom time</span>
            </button>
          </div>
          <Show when={customOpen()}>
            <div class="imsg-custom-date">
              <input
                type="datetime-local"
                value={customVal()}
                onInput={e => setCustomVal(e.currentTarget.value)}
              />
              <button type="button" class="imsg-btn pri" onClick={() => submitCustom(card())}>Set</button>
            </div>
          </Show>
        </div>
      </div>
    )}</Show>
  )
}
