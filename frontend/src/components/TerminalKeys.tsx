import { Show } from 'solid-js'
import { Icon } from './Icon'
import { TOP_ROW, ARROW_ROW, TAB_ROW, type QuickKey } from '../lib/terminalClipboard'

const SHIFT_LEFT: QuickKey = { label: 'Shift', icon: 'left', title: 'Shift+Left', raw: '\x1b[1;2D' }

export function TerminalKeys(props:{
  connected:boolean; codex:boolean; shell:boolean; selecting:boolean; pasting:boolean
  onKeyDown:(key:QuickKey,event:PointerEvent)=>void; onKeyClick:(key:QuickKey,event:MouseEvent)=>void
  stopRepeat:()=>void; rememberSelection:()=>void; copy:()=>void; paste:()=>void
}) {
  const keyButton = (q: QuickKey) => (
    <button
      type="button"
      class="btn term-key"
      classList={{ 'term-key-arrow': !!q.repeat, 'term-key-wide': !!q.wide && !props.codex }}
      disabled={!q.key && !props.connected}
      title={q.title}
      aria-label={q.title}
      onPointerDown={e => props.onKeyDown(q, e)}
      onMouseDown={e => e.preventDefault()}
      onPointerUp={props.stopRepeat}
      onPointerCancel={props.stopRepeat}
      onPointerLeave={props.stopRepeat}
      onContextMenu={e => e.preventDefault()}
      onClick={e => props.onKeyClick(q, e)}
    >{q.label}{q.icon ? <Icon name={q.icon} size={17}/> : null}</button>
  )

  return (
      <div class="terminal-keys">
        {TOP_ROW.map(keyButton)}
        <button
          type="button"
          class="btn term-key term-key-select"
          classList={{ active: props.selecting }}
          title="Select and copy text"
          aria-label="Select and copy text"
          onPointerDown={props.rememberSelection}
          onClick={props.copy}
        >{props.selecting ? 'Done' : 'Copy'}</button>
        <button
          type="button"
          class="btn term-key term-key-paste"
          classList={{ active: props.pasting }}
          title="Paste from clipboard"
          aria-label="Paste from clipboard"
          onClick={props.paste}
        >{props.pasting ? 'Done' : 'Paste'}</button>
        <Show when={props.codex}>{keyButton(SHIFT_LEFT)}</Show>
        {ARROW_ROW.map(keyButton)}
        <Show when={props.shell}>
          <div class="terminal-keys-tabs">{TAB_ROW.map(keyButton)}</div>
        </Show>
      </div>
  )
}
