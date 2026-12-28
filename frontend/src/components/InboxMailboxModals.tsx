import { Show, type JSX } from 'solid-js'
import type { InboxCounts } from '../api'
import type { InboxFilter } from '../lib/inboxTriage'
import { createPresence } from '../lib/presence'
import { FeatherMark } from './FeatherMark'
import { Count, Icon } from './Icon'

export function InboxSheet(props: {
  open: boolean
  title: string
  subtitle: string
  closeLabel: string
  onClose: () => void
  wide?: boolean
  children: JSX.Element
}) {
  const { shown, closing } = createPresence(() => props.open, 180)
  return <Show when={shown()}>
    <div class="imsg-fs-backdrop" classList={{ closing: closing() }} inert={closing()}
      role="dialog" aria-modal="true" aria-label={props.title}
      onClick={e => { if (e.target === e.currentTarget) props.onClose() }}>
      <div class="imsg-snooze-sheet" classList={{ 'imsg-zero-sheet': props.wide }}>
        <div class="imsg-snooze-head">
          <div><strong>{props.title}</strong><span>{props.subtitle}</span></div>
          <button type="button" class="imsg-fs-close" aria-label={props.closeLabel} onClick={props.onClose}>
            <Icon name="close" size={18}/>
          </button>
        </div>
        {props.children}
      </div>
    </div>
  </Show>
}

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
    <Show when={view().text}><span>{view().text}</span></Show>
  </div>
}

export function InboxZeroHelperModal(props: {
  open: boolean
  counts: InboxCounts
  staleCount: number
  onSweep: (scope: 'updates' | 'older_than' | 'source' | 'all_active', label: string, source?: string) => Promise<void>
  onClose: () => void
}) {
  return <InboxSheet open={props.open} title="Help Me Get to Zero" subtitle="Choose which threads to archive."
    wide closeLabel="Close helper" onClose={props.onClose}>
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
  </InboxSheet>
}
