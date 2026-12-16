import { For, Show } from 'solid-js'
import type { InboxCard } from '../api'
import type { SnoozePreset } from '../lib/inboxTriage'

const SNOOZE_OPTIONS: Array<{ preset: SnoozePreset; icon: string; label: string; sub: string }> = [
  { preset: '4h', icon: '☕', label: 'Later Today', sub: '+4 hours' },
  { preset: 'evening', icon: '🌙', label: 'This Evening', sub: '6:00 PM' },
  { preset: 'tomorrow', icon: '☀️', label: 'Tomorrow', sub: '8:00 AM' },
  { preset: 'weekend', icon: '🏖️', label: 'This Weekend', sub: 'Sat 9:00 AM' },
  { preset: 'week', icon: '📅', label: 'Next Week', sub: 'Mon 8:00 AM' },
  { preset: 'two_weeks', icon: '🗓️', label: 'In 2 Weeks', sub: '14 days' },
]

export function InboxSnoozeModal(props: {
  card: InboxCard | null
  onPick: (card: InboxCard, preset: SnoozePreset) => void
  onClose: () => void
}) {
  return (
    <Show when={props.card}>{(card) => (
      <div
        class="imsg-fs-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Snooze until"
        onClick={e => { if (e.target === e.currentTarget) props.onClose() }}
      >
        <div class="imsg-snooze-sheet">
          <div class="imsg-snooze-head">
            <div>
              <strong>Snooze until…</strong>
              <span>{card().chatTitle || card().headline}</span>
            </div>
            <button type="button" class="imsg-fs-close" aria-label="Cancel snooze" onClick={props.onClose}>×</button>
          </div>
          <div class="imsg-snooze-grid">
            <For each={SNOOZE_OPTIONS}>{(opt) => (
              <button
                type="button"
                class="imsg-snooze-tile"
                onClick={() => props.onPick(card(), opt.preset)}
              >
                <span class="imsg-snooze-ic" aria-hidden="true">{opt.icon}</span>
                <strong>{opt.label}</strong>
                <span>{opt.sub}</span>
              </button>
            )}</For>
          </div>
        </div>
      </div>
    )}</Show>
  )
}
