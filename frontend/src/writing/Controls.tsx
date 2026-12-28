import { Show } from 'solid-js'
import { Undo2 } from 'lucide-solid'
import type { Typing } from './typing'
import './typing.css'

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
