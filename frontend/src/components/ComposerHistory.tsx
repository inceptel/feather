import { For } from 'solid-js'
import { getInputHistory } from '../lib/composerUtils'
import { ActionIcon } from '../components/ActionIcon'

export function ComposerHistory(props:{close:()=>void; choose:(item:string)=>void}) {
  return <div class="history-popover">
    <div class="history-popover-head">
      <span>Sent history</span>
      <button type="button" class="icon-btn" aria-label="Close sent history" onClick={props.close}><ActionIcon name="close" size={17}/></button>
    </div>
    <For each={getInputHistory().slice(-25).reverse()}
      fallback={<div class="muted" style={{padding:'8px','font-size':'12px'}}>No history yet</div>}>{item=>
      <button type="button" class="history-item" onClick={()=>{props.close(); props.choose(item)}}>{item.slice(0,140)}</button>
    }</For>
  </div>
}
