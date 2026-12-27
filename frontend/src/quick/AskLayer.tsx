import { Show } from 'solid-js'
import { ActionIcon } from '../components/ActionIcon'
import type { SessionItem } from '../api'
import { AskSheet } from './AskSheet'
import type { QuickSend } from './send'
import './quick.css'

export function AskLayer(props: {quick:QuickSend; sessions:SessionItem[]}) {
  const {quick} = props
  return <>
    <Show when={quick.mode()}><AskSheet {...props}/></Show>
    <Show when={quick.status()}>{status=>
      <aside class="quick-notice" classList={{failed:status().stage==='error'}} role="status">
        <Show when={status().stage==='error'} fallback={
          <>
            <Show when={quick.busy()} fallback={<ActionIcon name="check" size={17}/>}><ActionIcon name="busy" size={16} class="quick-spin"/></Show>
            <span>{status().stage==='sending'?'Sending to ':status().stage==='resuming'?'Resuming ':'Submitted to '}{status().note.title}</span>
          </>
        }>
          <div><strong>Check delivery · {status().note.title}</strong>
            <p>{status().error}</p><p class="quick-original">{status().note.text}</p>
          </div>
          <button onClick={()=>void quick.retry()}>Retry</button>
          <button aria-label="Dismiss send error" onClick={quick.dismiss}><ActionIcon name="close" size={18}/></button>
        </Show>
      </aside>
    }</Show>
  </>
}
