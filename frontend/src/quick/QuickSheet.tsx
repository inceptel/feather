import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js'
import { ArrowUp, ChevronRight, LoaderCircle, Mic, PencilLine, Search, Send, Square, X, Zap } from 'lucide-solid'
import { fetchSessions, type SessionItem } from '../api'
import { agentName, shortTime, titleFor } from '../mobile/library'
import { canRoute, matchChats, prepareDirectory, type Match } from './match'
import { withoutGo } from './phrase'
import type { QuickSend } from './send'
import { quickVoice } from './voice'

export interface QuickProps {
  quick: QuickSend
  sessions: SessionItem[]
  avatar?: (session: SessionItem) => JSX.Element
}

export function QuickSheet(props: QuickProps & { voice: boolean }) {
  const {quick} = props
  const [rows,setRows] = createSignal(props.sessions)
  const [value,setValue] = createSignal('')
  const [chosen,setChosen] = createSignal<SessionItem>()
  const [loading,setLoading] = createSignal(true)
  const [failed,setFailed] = createSignal(false)
  const [warning,setWarning] = createSignal('')
  const [asked,setAsked] = createSignal(false)
  const [choosing,setChoosing] = createSignal(false)
  const [waiting,setWaiting] = createSignal(false)
  const [searching,setSearching] = createSignal(false)
  const [hits,setHits] = createSignal<SessionItem[]>()
  const directory = createMemo(()=>prepareDirectory(rows()))
  const result = createMemo(()=>matchChats(value(),directory()))
  const suggestion = () => chosen() || choosing() ? undefined : result().best
  const visible = createMemo(()=>{
    const matched = result().options.slice(0,20)
    if (!choosing()) return matched
    const other = directory().filter(to=>!matched.some(m=>m.to.s.id===to.s.id))
    return [...matched,...other.slice(0,20).map(to=>({to,message:result().best?.message || ''}))]
  })
  const preview = () => asked() && !choosing() ? visible()[0]?.message : ''
  const hasText = () => !!value().trim()
  let panel!: HTMLDialogElement
  let input!: HTMLTextAreaElement
  let closed = false, original = '', initialMessage = ''
  let load: AbortController | undefined
  let search: AbortController | undefined
  let queued: { session:SessionItem; text:string; manual:boolean } | undefined
  function reset() {
    queued=undefined
    setWaiting(false)
    setAsked(false)
    setChoosing(false)
    setWarning('')
    search?.abort()
    search=undefined
    setSearching(false)
    setHits(undefined)
  }
  function change(text: string) { reset(); setValue(text) }
  function pick(session: SessionItem, message='') {
    original = value()
    initialMessage = message
    setChosen(session)
    change(message)
    input.focus()
    input.setSelectionRange(message.length,message.length)
  }
  function clearTarget() {
    const edit = value() !== initialMessage
    const title = chosen()?.title || ''
    setChosen(undefined)
    change(edit ? title+': '+value() : original)
    input.focus()
    if (edit) input.setSelectionRange(0,title.length)
  }
  function send(session: SessionItem, text: string, manual=true) {
    if (closed || document.hidden || !text || waiting()) return
    if (navigator.onLine===false) { setWarning('You’re offline. Reconnect and try again.'); return }
    if (loading()) {
      queued={ session,text,manual }
      setWaiting(true)
      return
    }
    const current=rows().find(s=>s.id===session.id)
    if (!current || current.title!==session.title || !canRoute(current) || failed()) {
      setWarning('This chat is unavailable. Check the destination before sending.')
      return
    }
    quick.send(current,text)
  }

  function submit() {
    if (closed || document.hidden || !hasText() || waiting()) return
    setWarning('')
    const to=chosen(), hit=suggestion()
    if (to) { send(to,value().trim()); return }
    if (hit) {
      if (hit.message) send(hit.to.s,hit.message,false)
      else pick(hit.to.s)
      return
    }
    setAsked(true)
    if (!loading()) input.blur()
  }

  async function refresh() {
    load?.abort()
    const ac=load=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),10_000)
    setLoading(true)
    setFailed(false)
    try {
      const data=await fetchSessions('',2000,{signal:ac.signal})
      if (closed || ac!==load) return
      if (ac.signal.aborted || !Array.isArray(data.sessions)) throw new Error('Directory unavailable')
      setRows(data.sessions)
      setLoading(false)
      if (queued) {
        const expected=queued
        queued=undefined
        setWaiting(false)
        const found=suggestion()
        if (!expected.manual && (expected.session.id!==found?.to.s.id || expected.text!==found.message)) {
          setWarning('The matches changed. Check the destination and try again.')
        } else send(expected.session,expected.text)
      }
    } catch (e) {
      if (closed || ac!==load) return
      console.warn('[quick] chats unavailable',e)
      queued=undefined
      setWaiting(false)
      setLoading(false)
      setFailed(true)
    } finally { clearTimeout(timeout) }
  }

  // A mention inside a transcript is never enough to send automatically.
  async function searchOlder() {
    const term=result().anchor
    if (!term || searching()) return
    const ac=search=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),12_000)
    setSearching(true)
    setWarning('')
    try {
      const data=await fetchSessions(term,60,{signal:ac.signal})
      if (closed || ac!==search || ac.signal.aborted) return
      const seen = new Set(visible().map(m=>m.to.s.id))
      const extra=data.sessions.filter(s=>canRoute(s) && !seen.has(s.id))
      setHits(extra)
      const ids=new Set(rows().map(s=>s.id))
      setRows(prev=>[...prev,...extra.filter(s=>!ids.has(s.id))])
    } catch (e) {
      if (!closed && ac===search) setWarning('Couldn’t search messages. Try a different chat name.')
    } finally {
      clearTimeout(timeout)
      if (ac===search) setSearching(false)
    }
  }

  const voice = quickVoice((transcript,approved) => {
    const text=chosen() && approved ? withoutGo(transcript) : transcript
    change([value().trim(),text].filter(Boolean).join(' '))
    if (approved && chosen()) submit()
  },setWarning)
  function listen() {
    reset()
    if (!navigator.onLine) { setWarning('Reconnect to use the microphone.'); return }
    input?.blur()
    void voice.listen()
  }
  const dictating = () => voice.phase()!=='idle'
  createEffect(()=>{
    value()
    if (dictating()) return
    queueMicrotask(()=>{
      if (closed) return
      input.style.height='auto'
      input.style.height=input.scrollHeight+'px'
    })
  })
  onMount(() => {
    panel.showModal()
    if (props.voice) listen()
    else input.focus()
    void refresh()
    const hide=()=>{ if (document.hidden && (dictating() || waiting())) quick.close() }
    document.addEventListener('visibilitychange',hide)
    onCleanup(()=>{
      closed=true
      load?.abort()
      search?.abort()
      document.removeEventListener('visibilitychange',hide)
      panel.close()
    })
  })

  function chat(s:SessionItem) {
    return <>
      {props.avatar ? props.avatar(s) : <span class={'quick-badge badge-'+s.agent}>{agentName(s.agent).charAt(0)}</span>}
      <span class="quick-name"><strong>{titleFor(s)}</strong>
        <small>{agentName(s.agent)} · {shortTime(s.updatedAt)}{s.hasTmux || s.isActive ? ' · Live' : ''}</small>
      </span>
    </>
  }
  function option(hit: Match) {
    const canSend = () => !!hit.message && preview()===hit.message && !failed()
    return <button class="quick-row" type="button" onClick={()=>canSend() ? send(hit.to.s,hit.message) : pick(hit.to.s,hit.message)}>
      {chat(hit.to.s)}
      <Show when={canSend()} fallback={<ChevronRight size={17}/>}>
        <span class="quick-here">Send <Send size={15}/></span>
      </Show>
    </button>
  }

  return <dialog ref={panel} class="quick-dialog" aria-label="Quick send"
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{ e.preventDefault(); quick.close() }}
    onMouseDown={e=>{
      // Blurring on pointer down can put the button below the keyboard
      // before Safari dispatches its click. Keep editing until activation.
      if (document.activeElement===input && e.target.closest('button')) e.preventDefault()
    }}
    onClick={e=>{if (e.target===panel) quick.close()}}>
    <section class="quick-box">
      <header><span><Zap size={19}/>Quick send</span>
        <button type="button" aria-label="Close quick send" onClick={quick.close}><X size={21}/></button>
      </header>
      <Show when={chosen()}>{s=>
        <button class="quick-row quick-chosen" aria-label="Change destination" onClick={clearTarget} disabled={dictating()}>
          {chat(s())}<X size={18}/>
        </button>
      }</Show>

      <form class="quick-entry" onSubmit={e=>{ e.preventDefault(); if (!dictating()) submit() }}>
        <textarea ref={input} rows={1} aria-label="Chat and message" enterkeyhint="send" autocomplete="off" autocapitalize="off"
          placeholder={chosen()?'Message…':'Project: message, go'} value={value()} hidden={dictating()}
          onInput={e=>change(e.currentTarget.value)}
          onKeyDown={e=>{
            if (e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229) { e.preventDefault(); submit() }
          }}/>
        <Show when={!dictating()} fallback={
          <div class="quick-listen" role="status">
            <Show when={voice.phase()==='listening'} fallback={<><LoaderCircle class="quick-spin" size={19}/>{voice.phase()==='opening'?'Opening microphone…':'Transcribing…'}</>}>
              <span class="quick-level" style={{'--level':Math.min(1,voice.level())}}/><span>Listening · {voice.seconds()}s</span>
              <button type="button" aria-label="Finish recording" onClick={()=>voice.finish()}><Square size={17}/></button>
            </Show>
          </div>
        }>
          <button type="button" aria-label="Dictate quick message" title="Dictate" onClick={listen}><Mic size={21}/></button>
        </Show>
        <Show when={dictating()} fallback={
          <button class="quick-go" type="submit" disabled={!hasText() || waiting() || failed()} aria-label="Send quick message">
            <Show when={!waiting()} fallback={<LoaderCircle class="quick-spin" size={20}/>}><ArrowUp size={23}/></Show>
          </button>
        }>
          <button type="button" class="quick-go" aria-label={chosen()?"Send recording":"Review recording"} disabled={voice.phase()!=='listening'} onClick={()=>voice.finish(true)}><ArrowUp size={23}/></button>
        </Show>
      </form>
      <Show when={failed()}><div role="alert" class="quick-warning">Couldn’t refresh chats.
        <button onClick={()=>void refresh()}>Retry</button></div></Show>
      <Show when={warning()}><div role="alert" class="quick-warning">{warning()}</div></Show>
      <div class="quick-results">
        <Show when={!dictating()} fallback={
          <p>Say the chat name or number, then your message. End with “go” to send, or pause to review.</p>
        }>
          <Show when={!chosen()}>
            <Show when={hasText()} fallback={
              <>
                <p>Start with a chat name or number, then your message. For voice, say “go” at the end to send.</p>
                <h3>Recent chats</h3>
                <For each={directory().slice(0,20)} fallback={<p>{loading()?'Finding chats…':'No recent chats.'}</p>}>
                  {to=><button type="button" class="quick-row" onClick={()=>pick(to.s)}>{chat(to.s)}<ChevronRight size={17}/></button>}
                </For>
              </>
            }>
              <Show when={suggestion()} fallback={
                <>
                  <h3>{loading()?'Finding chats…':preview()?'Choose where to send':'Choose a chat'}</h3>
                  <Show when={preview()}><p class="quick-copy">{preview()}</p></Show>
                  <For each={visible()} fallback={<Show when={!loading()}><p>No clear title match. Try a chat name or number.</p></Show>}>{option}</For>
                  <Show when={result().anchor.length>=2 && !failed() && !loading()}>
                    <Show when={hits()} fallback={
                      <button class="quick-older" disabled={searching()} onClick={()=>void searchOlder()}>
                        <Search size={16}/>{searching()?'Looking through messages…':'Search messages for “'+result().anchor+'”'}
                      </button>
                    }>{more=>
                      <><h3>Message matches</h3><For each={more()} fallback={<p>No other chats found.</p>}>
                        {s=><button type="button" class="quick-row" onClick={()=>pick(s,result().p.body || value())}>{chat(s)}<ChevronRight size={17}/></button>}
                      </For></>
                    }</Show>
                  </Show>
                </>
              }>{hit=>
                <div class="quick-preview" aria-live="polite">
                  <h3>To</h3>
                  <button type="button" class="quick-row" title="Choose another chat"
                    onClick={()=>{ setChoosing(true); input.blur() }}>{chat(hit().to.s)}<ChevronRight size={18}/></button>
                  <Show when={hit().message} fallback={<p>Add a message or press Enter to use this chat.</p>}>
                    <h3>Message</h3>
                    <button class="quick-edit" aria-label="Edit outgoing message" onClick={()=>pick(hit().to.s,hit().message)}>
                      <span>{hit().message}</span><PencilLine size={17}/>
                    </button>
                  </Show>
                </div>
              }</Show>
            </Show>
          </Show>
        </Show>
      </div>
    </section>
  </dialog>
}
