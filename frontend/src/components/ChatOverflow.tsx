import { Show } from 'solid-js'
import type { SessionItem } from '../api'
import { apiUrl } from '../lib/path'
import { createPresence } from '../lib/presence'
import { Icon } from './Icon'

export function ChatOverflow(props: {
  open: boolean
  chatId: string
  session: SessionItem | null
  working: boolean
  pinned: boolean
  promptsOnly?: boolean
  onKeepWorking: () => Promise<void>
  onToggle: () => void
  onClose: () => void
  onTogglePromptsOnly: () => void
  onTogglePin: () => Promise<void>
  onRename: () => Promise<void>
  onInterrupt: () => Promise<void>
  onTab: (tab: 'page' | 'sidecar') => void
  onArchive: () => Promise<void>
}) {
  const { shown, closing } = createPresence(() => props.open, 150)
  const run = (task: () => unknown) => () => { props.onClose(); void task() }
  return <div class="overflow-wrap">
    <button class="btn btn-icon" aria-label="Chat actions" title="More actions" aria-expanded={props.open} onClick={props.onToggle}><Icon name="more" size={19}/></button>
    <Show when={shown()}>
      <Show when={!closing()}><button type="button" class="overflow-backdrop" aria-label="Close chat actions" onClick={props.onClose}/></Show>
      <div class="overflow-menu" classList={{ closing: closing() }} role="menu" inert={closing()}>
        <Show when={props.session && !props.session.archived}>
          <button class="overflow-item" classList={{danger: props.session?.autopilot?.enabled}} onClick={run(props.onKeepWorking)}>
            <Icon name="repeat"/>{props.session?.autopilot?.enabled ? 'Stop auto' : 'Keep working'}
          </button>
          <Show when={props.working}>
            <button class="overflow-item" onClick={run(props.onInterrupt)}><Icon name="stop"/>Interrupt (Ctrl+C)</button>
          </Show>
          <Show when={!props.session?.sidecars?.length && !props.session?.isSidecarPeer}>
            <button class="overflow-item" onClick={run(() => props.onTab('sidecar'))}><Icon name="sidecar"/>Start sidecar</button>
          </Show>
          <Show when={!props.session?.hasFrontPage && !props.session?.hasLinks}>
            <button class="overflow-item" onClick={run(() => props.onTab('page'))}><Icon name="plus"/>Add link</button>
          </Show>
        </Show>
        <button class="overflow-item" onClick={run(props.onTogglePin)}><Icon name={props.pinned ? 'unpin' : 'pin'}/>{props.pinned ? 'Unpin chat' : 'Pin chat'}</button>
        <button type="button" class={`overflow-item overflow-toggle ${props.promptsOnly ? 'is-on' : ''}`} data-testid="toggle-prompts-only" onClick={run(props.onTogglePromptsOnly)}>
          <Icon name="message"/><span class="overflow-label">Prompts only</span><span class="overflow-state">{props.promptsOnly ? 'On' : 'Off'}</span>
        </button>
        <button class="overflow-item" onClick={run(props.onRename)}><Icon name="pencil"/>Rename chat</button>
        <button class="overflow-item" onClick={run(() => window.open(apiUrl(`/api/sessions/${props.chatId}/export`), '_blank'))}><Icon name="download"/>Export Markdown</button>
        <div class="overflow-sep"/>
        <button class="overflow-item danger" onClick={run(props.onArchive)}><Icon name="archive"/>Archive chat</button>
      </div>
    </Show>
  </div>
}
