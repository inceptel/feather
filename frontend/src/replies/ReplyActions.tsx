import { For, Show, createSignal, type JSX } from 'solid-js'
import { ActionIcon } from '../components/ActionIcon'
import { createReplies, Replies, useReplies } from './desk'
import { preference, quote, type ContextNote, type Quoted } from './format'
import './replies.css'

export function ReplyThread(props:{sessionId:string; children:JSX.Element}) {
  const box=createReplies(()=>props.sessionId)
  return <Replies.Provider value={box}>{props.children}</Replies.Provider>
}

export function ReplyActions(props:{id:string; text:string}) {
  const box=useReplies()
  if (!box) return null
  const liked=()=>box.liked(props.id)
  const label=()=>liked() ? 'Remove thumbs up' : 'Thumbs up'
  return <>
    <button type="button" class="msg-act-btn msg-like" aria-label={label()} aria-pressed={liked()}
      title={liked() ? label() : 'Thumbs up · shared with your next message in this chat'}
      onMouseDown={e=>e.preventDefault()} onClick={()=>box.toggle(props.id,props.text)}>
      <ActionIcon name="like" size={17} filled={liked()}/>
    </button>
    <button type="button" class="msg-act-btn msg-reply" title="Reply to this message"
      onClick={()=>box.select(quote(props.id,props.text))}><ActionIcon name="reply" size={16}/>Reply</button>
  </>
}

export function ReplyDraft() {
  const desk=useReplies()
  return <Show when={desk?.reply()}>{q=>
    <div class="reply-draft">
      <div role="status"><strong>Replying to</strong><span>{q().text}</span></div>
      <button type="button" aria-label="Cancel reply" class="icon-btn" onMouseDown={e=>e.preventDefault()}
        onClick={()=>desk?.select()}><ActionIcon name="close" size={18}/></button>
    </div>
  }</Show>
}

function Preview(props:{q:Quoted; jump:(id:string)=>boolean; like?:boolean}) {
  const [full,expand]=createSignal(false)
  const label=()=>props.like ? 'Thumbs up' : 'In reply to'
  return <button type="button" class="reply-preview" aria-expanded={full()} title={props.q.text}
    onClick={()=>{if (full() || !props.jump(props.q.id)) expand(v=>!v)}}>
    <strong>{props.like ? <ActionIcon name="like" size={13} filled/> : <ActionIcon name="reply" size={13}/>} {label()}</strong>
    <span>{props.q.text}</span>
  </button>
}

export function SentNote(props:{note:ContextNote; jump:(id:string)=>boolean}) {
  return <>
    <Show when={props.note.liaison}>
      <details class="sent-likes chat-preference">
        <summary>Longer jobs go to sidecars</summary>
        <p>{preference}</p>
      </details>
    </Show>
    <Show when={props.note.replyTo}>{q=><Preview q={q()} jump={props.jump}/>}</Show>
    <Show when={props.note.thumbsUp?.length}>
      <details class="sent-likes">
        <summary><ActionIcon name="like" size={13} filled/> {props.note.thumbsUp!.length===1?'Liked a message':'Liked '+props.note.thumbsUp!.length+' messages'}</summary>
        <For each={props.note.thumbsUp}>{q=><Preview q={q} like jump={props.jump}/>}</For>
      </details>
    </Show>
  </>
}
