import { Show, createEffect, onCleanup } from 'solid-js'
import { apiUrl } from '../lib/path'
import { createPresence } from '../lib/presence'
import { Icon } from './Icon'
import { KeyboardBumpControl } from './KeyboardBumpControl'
import { MocapMenuItem } from './VoiceMotionBar'

export function ChatOverflow(props: {
  open: boolean
  chatId: string | null
  pinned: boolean
  promptsOnly?: boolean
  onHelpers?: () => void
  onKeepWorking?: () => Promise<void>
  onToggle: () => void
  onClose: () => void
  onTogglePromptsOnly: () => void
  onTogglePin: () => Promise<void>
  onRename: () => Promise<void>
  onInterrupt: () => Promise<void>
  onResume: () => Promise<void>
  onArchive: () => Promise<void>
}) {
  const { shown, closing } = createPresence(() => props.open, 150)
  const run = (task: () => unknown) => () => { props.onClose(); void task() }
  createEffect(() => {
    if (!props.open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      props.onClose()
    }
    window.addEventListener('keydown', onKey, true)
    onCleanup(() => window.removeEventListener('keydown', onKey, true))
  })
  return <div class="overflow-wrap">
    <button class="btn btn-icon" aria-label="Chat actions" title="More actions" aria-expanded={props.open} onClick={props.onToggle}><Icon name="more" size={19}/></button>
    <Show when={shown()}>
      <Show when={!closing()}><button type="button" class="overflow-backdrop" aria-label="Close chat actions" onClick={props.onClose}/></Show>
      <div class="overflow-menu" classList={{ closing: closing() }} role="menu" inert={closing()}>
        <Show when={props.onKeepWorking}>
          <button type="button" class="overflow-item compact-auto" onClick={run(() => props.onKeepWorking?.())}><Icon name="repeat"/>Keep working</button>
        </Show>
        <Show when={props.onHelpers}>
          <button type="button" class="overflow-item" onClick={run(() => props.onHelpers?.())}><Icon name="settings"/>Chat helpers</button>
        </Show>
        <a class="overflow-item" href={'#' + props.chatId} target="_blank" rel="noopener" onClick={props.onClose}><Icon name="open"/>Open in new tab</a>
        <button class="overflow-item" onClick={run(props.onTogglePin)}><Icon name={props.pinned ? 'unpin' : 'pin'}/>{props.pinned ? 'Unpin chat' : 'Pin chat'}</button>
        <button type="button" class={`overflow-item overflow-toggle ${props.promptsOnly ? 'is-on' : ''}`} data-testid="toggle-prompts-only" onClick={run(props.onTogglePromptsOnly)}>
          <Icon name="message"/><span class="overflow-label">Prompts only</span><span class="overflow-state">{props.promptsOnly ? 'On' : 'Off'}</span>
        </button>
        <button class="overflow-item" onClick={run(props.onRename)}><Icon name="pencil"/>Rename chat</button>
        <button class="overflow-item" onClick={run(() => window.open(apiUrl(`/api/sessions/${props.chatId}/export`), '_blank'))}><Icon name="download"/>Export Markdown</button>
        <button class="overflow-item" onClick={run(props.onInterrupt)}><Icon name="stop"/>Interrupt (Ctrl+C)</button>
        <button class="overflow-item" onClick={run(props.onResume)}><Icon name="refresh"/>Resume tmux</button>
        <MocapMenuItem onDone={props.onClose}/>
        <KeyboardBumpControl/>
        <div class="overflow-sep"/>
        <button class="overflow-item danger" onClick={run(props.onArchive)}><Icon name="archive"/>Archive chat</button>
      </div>
    </Show>
  </div>
}
