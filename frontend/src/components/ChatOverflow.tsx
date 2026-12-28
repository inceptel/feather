import { Show, type JSX } from 'solid-js'
import { Bug, Copy } from 'lucide-solid'
import type { SessionItem } from '../api'
import { apiUrl } from '../lib/path'
import { createPresence } from '../lib/presence'
import { Icon } from './Icon'

type Actions = {
  chatId: string
  session?: SessionItem | null
  working: boolean
  pinned: boolean
  promptsOnly?: boolean
  onKeepWorking: () => void
  onClose: () => void
  onTogglePromptsOnly: () => void
  onTogglePin: () => void
  onRename: () => void
  onInterrupt: () => void
  onArchive: () => void
}

type Desktop = { onTab: (tab: 'page' | 'sidecar') => void }
type Phone = { glyph: JSX.Element; onCopy: () => void; onCapture: () => void; confirming: boolean }

export function ChatActions(props: Actions & { phone?: Phone; desktop?: Desktop }) {
  const line = props.phone ? 'menu-line' : 'overflow-item'
  const danger = props.phone ? 'rose' : 'danger'
  const writable = () => props.session && !props.session.archived
  const auto = () => !!props.session?.autopilot?.enabled
  // The phone holds its sheet open for progress, retry and archive confirmation.
  const run = (action: () => void) => () => {
    if (props.desktop) props.onClose()
    action()
  }
  return <>
    <Show when={writable()}>
      <button class={line} classList={{ [danger]: auto() }} aria-pressed={auto()} onClick={run(props.onKeepWorking)}>
        <Icon name="repeat"/><span>{auto() ? 'Stop auto' : 'Keep working'}</span>
        <Show when={props.phone}><small>{auto() ? 'On' : 'Off'}</small></Show>
      </button>
      <Show when={props.working}>
        <button class={line} onClick={run(props.onInterrupt)}><Icon name="stop"/>Interrupt{props.desktop && ' (Ctrl+C)'}</button>
      </Show>
      <Show when={props.desktop}>{desktop => <>
        <Show when={!props.session?.sidecars?.length && !props.session?.isSidecarPeer}>
          <button class={line} onClick={run(() => desktop().onTab('sidecar'))}><Icon name="sidecar"/>Start sidecar</button>
        </Show>
        <Show when={!props.session?.hasFrontPage && !props.session?.hasLinks}>
          <button class={line} onClick={run(() => desktop().onTab('page'))}><Icon name="plus"/>Add link</button>
        </Show>
      </>}</Show>
    </Show>
    <button class={line} onClick={run(props.onTogglePin)}>
      <Icon name={props.pinned ? 'unpin' : 'pin'}/>{props.pinned ? 'Unpin chat' : 'Pin chat'}
    </button>
    <button class={line} onClick={run(props.onRename)}>
      {props.phone?.glyph || <Icon name="pencil"/>}{props.phone ? 'Name and icon' : 'Rename chat'}
    </button>
    <button class={line} data-testid="toggle-prompts-only" aria-pressed={!!props.promptsOnly} onClick={run(props.onTogglePromptsOnly)}>
      <Icon name="message"/>
      <span class="overflow-label">{props.phone && props.promptsOnly ? 'Show all messages' : 'Prompts only'}</span>
      <Show when={props.desktop}><span class="overflow-state">{props.promptsOnly ? 'On' : 'Off'}</span></Show>
    </button>
    <Show when={props.phone}>{phone =>
      <button class={line} onClick={phone().onCopy}><Copy/>Copy chat link</button>
    }</Show>
    <a class={line} href={apiUrl('/api/sessions/' + props.chatId + '/export')} target="_blank" rel="noopener" onClick={props.onClose}>
      <Icon name="download"/>Export Markdown
    </a>
    <Show when={props.phone}>{phone =>
      <button class={line} onClick={phone().onCapture}><Bug/>Report a bug</button>
    }</Show>
    <Show when={writable()}>
      <Show when={props.desktop}><div class="overflow-sep"/></Show>
      <button class={line + ' ' + danger} onClick={run(props.onArchive)}>
        <Icon name="archive"/>{props.phone?.confirming ? 'Tap again to archive. The transcript is kept.' : 'Archive chat'}
      </button>
    </Show>
  </>
}

export function ChatOverflow(props: Actions & Desktop & { open: boolean; onToggle: () => void }) {
  const { shown, closing } = createPresence(() => props.open, 150)
  return <div class="overflow-wrap">
    <button class="btn btn-icon" aria-label="Chat actions" title="More actions" aria-expanded={props.open} onClick={props.onToggle}><Icon name="more" size={19}/></button>
    <Show when={shown()}>
      <Show when={!closing()}><button type="button" class="overflow-backdrop" aria-label="Close chat actions" onClick={props.onClose}/></Show>
      <div class="overflow-menu" classList={{ closing: closing() }} role="menu" inert={closing()}>
        <ChatActions {...props} desktop={props}/>
      </div>
    </Show>
  </div>
}
