import { Show } from 'solid-js'
import { ActionIcon } from '../components/ActionIcon'
import type { Typing } from './typing'
import './typing.css'

export function TypingControls(props:{edit:Typing}) {
  const {edit}=props
  return <Show when={edit.enabled()}>
    <div class="typing-tools">
      <button type="button" aria-label="Turn off AI autocorrect"
        title="Turn off AI autocorrect" onMouseDown={e=>e.preventDefault()} onClick={edit.disable}>
        AI on <ActionIcon name="close" size={14}/>
      </button>
      <span role="status">{edit.working() ? 'Checking…' : edit.paused() ? 'AI fixes paused' : edit.last()?.label || 'Live autocorrect'}</span>
      <Show when={edit.last()}>{v=>
        <button type="button" title={'Undo '+v().label} aria-label="Undo AI correction"
          onMouseDown={e=>e.preventDefault()} onClick={edit.undo}><ActionIcon name="undo" size={16}/> Undo</button>
      }</Show>
    </div>
  </Show>
}
