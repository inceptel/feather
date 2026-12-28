import { ArrowUp, LoaderCircle, Maximize2, Mic, Minimize2 } from 'lucide-solid'

export function ComposeActions(props:{
  phone?:boolean; expanded:boolean; recording:boolean; level:number; time:string; sending:boolean; disabled:boolean
  expand:()=>void; mic:()=>void; submit:()=>void
}) {
  return <>
    <button type="button" class="icon-btn" title={props.expanded ? 'Collapse editor (Esc)' : 'Full-screen editor'} aria-label={props.expanded ? 'Collapse editor' : 'Expand editor'} onClick={() => props.expand()}>
      {props.expanded ? <Minimize2 size={18}/> : <Maximize2 size={18}/>}
    </button>
    <button
      type="button"
      class={`icon-btn ${props.recording ? 'btn-danger' : ''}`}
      style={props.recording ? { background: `rgba(248, 81, 73, ${0.22 + props.level * 0.55})` } : undefined}
      title={props.recording ? 'Stop recording' : 'Voice memo'}
      aria-label={props.recording ? 'Stop recording' : 'Record voice memo'}
      onClick={() => props.mic()}
    >
      {props.recording ? props.time : <Mic size={20}/>}
    </button>
    <button
      type="button"
      class="btn btn-primary" aria-label="Send"
      style={{ 'min-height': '44px' }}
      disabled={props.disabled}
      onClick={() => props.submit()}
    >
      {props.sending ? <LoaderCircle size={20} class="spin"/> : props.phone ? <ArrowUp size={22} stroke-width={2.5}/> : <><ArrowUp size={17} stroke-width={2.4}/>Send</>}
    </button>
  </>
}
