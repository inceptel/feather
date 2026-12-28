import { Show } from 'solid-js'
import { Check, LoaderCircle, Mic, X, Zap } from 'lucide-solid'
import { AskSheet } from './AskSheet'
import { QuickSheet, type QuickProps } from './QuickSheet'
import type { QuickSend } from './send'
import './quick.css'

export function QuickDock(props: { quick:QuickSend }) {
  return <button class="quick-dock" aria-label="Ask" aria-haspopup="dialog"
    disabled={props.quick.blocked()} onClick={()=>props.quick.launch()}>
    <span><Zap size={21}/></span>Ask
  </button>
}

export function QuickMic(props:{quick:QuickSend}) {
  return <button class="quick-mic" aria-label={props.quick.smart ? "Ask by voice" : "Speak a quick message"} title={props.quick.smart ? "Ask by voice" : "Speak a quick message"} aria-haspopup="dialog"
    disabled={props.quick.blocked()} onClick={()=>props.quick.launch('voice')}><Mic size={20}/></button>
}

export function QuickBar(props: { quick:QuickSend }) {
  return <div class="quick-bar">
    <button aria-label="Quick send" aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog"
      title="Quick send (Ctrl K or Command K)" disabled={props.quick.blocked()} onClick={()=>props.quick.launch()}>
      <Zap size={17}/><span>Quick send</span>
    </button>
    <QuickMic quick={props.quick}/>
  </div>
}

export function QuickLayer(props: QuickProps) {
  const {quick} = props
  return <>
    <Show when={quick.mode()}>{mode=>quick.smart || mode()==='ask'
      ? <AskSheet {...props} voice={mode()==='voice'}/>
      : <QuickSheet {...props} voice={mode()==='voice'}/>}</Show>
    <Show when={quick.status()}>{status=>
      <aside class="quick-notice" classList={{failed:status().stage==='error'}} role="status">
        <Show when={status().stage==='error'} fallback={
          <>
            <Show when={quick.busy()} fallback={<Check size={17}/>}><LoaderCircle size={16} class="quick-spin"/></Show>
            <span>{status().stage==='sending'?'Sending to ':status().stage==='resuming'?'Resuming ':'Submitted to '}{status().note.title}</span>
          </>
        }>
          <div><strong>Check delivery · {status().note.title}</strong>
            <p>{status().error}</p><p class="quick-original">{status().note.text}</p>
          </div>
          <button onClick={()=>void quick.retry()}>Retry</button>
          <button aria-label="Dismiss send error" onClick={quick.dismiss}><X size={18}/></button>
        </Show>
      </aside>
    }</Show>
  </>
}
