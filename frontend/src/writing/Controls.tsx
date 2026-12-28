import { Show } from 'solid-js'
import { SpellCheck, Undo2 } from 'lucide-solid'
import type { Typing } from './typing'
import './typing.css'

export function TypingToggle(props:{edit:Typing}) {
  const {edit}=props
  const label=()=>!edit.enabled() ? 'Turn on AI autocorrect' : 'Turn off AI autocorrect'
  return <Show when={edit.available() || edit.enabled()}>
    <span class="typing-toggle">
      <button type="button" classList={{checking:edit.working(),paused:edit.paused() && edit.enabled()}}
        title={label()+' · uses Codex and recent text in this chat'} aria-label={label()} aria-pressed={edit.enabled()}
        onMouseDown={e=>e.preventDefault()} onClick={edit.toggle}>
        <Show when={edit.working()} fallback={<><SpellCheck size={18}/><span>AI</span></>}>
          <span role="status">Checking…</span>
        </Show>
      </button>
    </span>
  </Show>
}

export function TypingNotice(props:{edit:Typing}) {
  const {edit}=props
  return <Show when={edit.last()} fallback={<Show when={edit.paused() && edit.enabled()}>
    <small class="typing-paused" role="status">AI fixes paused. You can keep typing.</small>
  </Show>}>{v=>
    <div class="typing-notice">
      <span role="status">{v().label}</span>
      <button type="button" title={'Undo '+v().label} aria-label="Undo AI correction"
        onMouseDown={e=>e.preventDefault()} onClick={edit.undo}><Undo2 size={16}/> Undo</button>
    </div>
  }</Show>
}
