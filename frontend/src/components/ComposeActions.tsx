import { Show } from 'solid-js'
import { ArrowUp, LoaderCircle, Maximize2, Mic, Minimize2 } from 'lucide-solid'
import type { createVoiceRecorder } from '../lib/useVoiceRecorder'

type Recorder = ReturnType<typeof createVoiceRecorder>

export function VoiceButton(props: { voice: Recorder; inbox?: string; time?: string }) {
  const { voice } = props
  const label = () => voice.recording() ? 'Stop recording' : props.inbox || 'Record voice memo'
  return <Show when={voice.available() || voice.recording()}>
    <button type="button" title={label()} aria-label={label()} onClick={() => void voice.toggleMic()}
      class={props.inbox ? 'imsg-mic-btn' : 'icon-btn'}
      classList={{ 'btn-danger': !props.inbox && voice.recording(), recording: !!props.inbox && voice.recording() }}
      style={!props.inbox && voice.recording() ? { background: `rgba(248, 81, 73, ${0.22 + voice.audioLevel() * 0.55})` } : undefined}>
      {voice.recording() ? props.time || voice.recSec() + 's' : <Mic size={20}/>}
    </button>
  </Show>
}

export function ComposeActions(props:{
  phone?:boolean; expanded:boolean; long:boolean; voice:Recorder; time:string; sending:boolean; disabled:boolean
  expand:()=>void; submit:()=>void
}) {
  return <>
    <Show when={props.expanded || props.long}>
      <button type="button" class="icon-btn" title={props.expanded ? 'Collapse editor (Esc)' : 'Full-screen editor'}
        aria-label={props.expanded ? 'Collapse editor' : 'Expand editor'} onClick={() => props.expand()}>
        {props.expanded ? <Minimize2 size={18}/> : <Maximize2 size={18}/>}
      </button>
    </Show>
    <VoiceButton voice={props.voice} time={props.time}/>
    <button type="button" class="btn btn-primary" aria-label="Send" disabled={props.disabled} onClick={() => props.submit()}>
      {props.sending ? <LoaderCircle size={20} class="spin"/> : props.phone ? <ArrowUp size={22} stroke-width={2.5}/> : <><ArrowUp size={17} stroke-width={2.4}/>Send</>}
    </button>
  </>
}
