import { For, Show, createSignal } from 'solid-js'
import { computeSnoozeUntil, type SnoozePreset } from '../lib/inboxTriage'
import { SettingsDialog } from './SettingsDialog'
import { Icon, type IconName } from './Icon'

const options: Array<[SnoozePreset, IconName, string, string]> = [
  ['4h', 'coffee', 'In four hours', ''],
  ['evening', 'moon', 'This evening', '6 pm'],
  ['tomorrow', 'sun', 'Tomorrow', '8 am'],
  ['weekend', 'beach', 'This weekend', 'Sat 9 am'],
  ['week', 'calendar', 'Next week', 'Mon 8 am'],
  ['month', 'month', 'In a month', '30 days'],
  ['someday', 'cloud', 'Someday', ''],
]

export function InboxSnoozeModal(props: {
  title: string
  onPick: (until: number) => void
  onClose: () => void
}) {
  const [custom, setCustom] = createSignal(false)
  const [date, setDate] = createSignal('')
  const valid = () => Date.parse(date()) > Date.now()
  return <SettingsDialog title="Snooze until" closeLabel="Cancel snooze" dismiss={props.onClose}>
    <p class="snooze-title">{props.title}</p>
    <div class="snooze-options">
      <For each={options}>{([preset, icon, name, time]) =>
        <button onClick={() => props.onPick(computeSnoozeUntil(preset))}>
          <Icon name={icon} size={19}/>{name}<small>{time}</small>
        </button>
      }</For>
      <button aria-expanded={custom()} onClick={() => setCustom(v => !v)}>
        <Icon name="clock" size={19}/>Pick date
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
