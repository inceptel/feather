import { For, Show, createSignal } from 'solid-js'
import { computeSnoozeUntil, type SnoozePreset } from '../lib/inboxTriage'
import { SettingsDialog } from './SettingsDialog'
import { Icon, type IconName } from './Icon'

const options: Array<[SnoozePreset, IconName, string, string]> = [
  ['4h', 'coffee', 'Later Today', '+4 hours'],
  ['evening', 'moon', 'This Evening', '6:00 PM'],
  ['tomorrow', 'sun', 'Tomorrow', '8:00 AM'],
  ['weekend', 'beach', 'This Weekend', 'Sat 9:00 AM'],
  ['week', 'calendar', 'Next Week', 'Mon 8:00 AM'],
  ['month', 'month', 'In a Month', '+30 days'],
  ['someday', 'cloud', 'Someday', 'No deadline'],
]

export function InboxSnoozeModal(props: {
  title: string
  closing: boolean
  onPick: (until: number) => void
  onClose: () => void
}) {
  const [custom, setCustom] = createSignal(false)
  const [date, setDate] = createSignal('')
  const valid = () => Date.parse(date()) > Date.now()
  return <SettingsDialog title="Snooze until" closeLabel="Cancel snooze" closing={props.closing} dismiss={props.onClose}>
    <p class="snooze-title">{props.title}</p>
    <div class="snooze-options">
      <For each={options}>{([preset, icon, name, time]) =>
        <button onClick={() => props.onPick(computeSnoozeUntil(preset))}>
          <span class="snooze-icon"><Icon name={icon} size={22}/></span>
          <strong>{name}</strong><small>{time}</small>
        </button>
      }</For>
      <button aria-expanded={custom()} onClick={() => setCustom(v => !v)}>
        <span class="snooze-icon"><Icon name="clock" size={22}/></span>
        <strong>Pick Date</strong><small>Custom time</small>
      </button>
    </div>
    <Show when={custom()}>
      <form class="snooze-custom" onSubmit={e => { e.preventDefault(); if (valid()) props.onPick(Date.parse(date())) }}>
        <input aria-label="Snooze date and time" type="datetime-local" value={date()} onInput={e => setDate(e.currentTarget.value)}/>
        <button class="btn" disabled={!valid()}>Set</button>
      </form>
    </Show>
  </SettingsDialog>
}
