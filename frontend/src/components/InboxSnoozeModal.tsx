import { For, Show, createMemo, createSignal } from 'solid-js'
import type { InboxCard } from '../api'
import type { SnoozePreset } from '../lib/inboxTriage'
import { createPresence } from '../lib/presence'
import { Icon, type IconName } from './Icon'

const SNOOZE_OPTIONS: Array<{ preset: SnoozePreset; icon: IconName; label: string; sub: string }> = [
  { preset: '4h', icon: 'coffee', label: 'Later Today', sub: '+4 hours' },
  { preset: 'evening', icon: 'moon', label: 'This Evening', sub: '6:00 PM' },
  { preset: 'tomorrow', icon: 'sun', label: 'Tomorrow', sub: '8:00 AM' },
  { preset: 'weekend', icon: 'beach', label: 'This Weekend', sub: 'Sat 9:00 AM' },
  { preset: 'week', icon: 'calendar', label: 'Next Week', sub: 'Mon 8:00 AM' },
  { preset: 'month', icon: 'month', label: 'In a Month', sub: '+30 days' },
  { preset: 'someday', icon: 'cloud', label: 'Someday', sub: 'No deadline' },
]

export function InboxSnoozeModal(props: {
  card: InboxCard | null
  onPick: (card: InboxCard, preset: SnoozePreset) => void
  onPickCustom: (card: InboxCard, untilMs: number) => void
  onClose: () => void
}) {
  const [customOpen, setCustomOpen] = createSignal(false)
  const [customVal, setCustomVal] = createSignal('')
  const { shown, closing } = createPresence(() => !!props.card, 180)
  const last = createMemo<InboxCard | null>(before => props.card || before, null)

  function submitCustom(card: InboxCard) {
    const ms = Date.parse(customVal())
    if (!Number.isFinite(ms) || ms <= Date.now()) return
    setCustomOpen(false)
    setCustomVal('')
    props.onPickCustom(card, ms)
  }

  return (
    <Show when={shown() && last()}>{(card) => (
      <div
        class="imsg-fs-backdrop"
        classList={{ closing: closing() }}
        inert={closing()}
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
            <button type="button" class="imsg-fs-close" aria-label="Cancel snooze" onClick={() => { setCustomOpen(false); props.onClose() }}><Icon name="close" size={18}/></button>
          </div>
          <div class="imsg-snooze-grid">
            <For each={SNOOZE_OPTIONS}>{(opt) => (
              <button
                type="button"
                class="imsg-snooze-tile"
                onClick={() => { setCustomOpen(false); props.onPick(card(), opt.preset) }}
              >
                <span class="imsg-snooze-ic" aria-hidden="true"><Icon name={opt.icon} size={22}/></span>
                <strong>{opt.label}</strong>
                <span>{opt.sub}</span>
              </button>
            )}</For>
            <button
              type="button"
              class={`imsg-snooze-tile ${customOpen() ? 'on' : ''}`}
              onClick={() => setCustomOpen(v => !v)}
            >
              <span class="imsg-snooze-ic" aria-hidden="true"><Icon name="clock" size={22}/></span>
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
