import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { ActionIcon } from '../components/ActionIcon'
import { fetchSessions, type SessionItem } from '../api'
import { canRoute } from './match'
import type { Choice } from './askMatch'
import { askVoice } from './askVoice'
import { lookAhead } from './lookAhead'
import type { QuickSend } from './send'
import './ask.css'

function shortTime(stamp:string) {
  const date=new Date(stamp)
  return isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined,{month:'short',day:'numeric'})
}

export function AskSheet(props:{quick:QuickSend; sessions:SessionItem[]}) {
  const {quick}=props
  const [rows,setRows]=createSignal(props.sessions)
  const [value,setValue]=createSignal('')
  const [warning,warn]=createSignal('')
  const [loading,setLoading]=createSignal(true)
  const [failed,setFailed]=createSignal(false)
  const [expanded,expand]=createSignal(false)
  const [waiting,setWaiting]=createSignal(false)
  const [picked,pick]=createSignal<SessionItem>()
  const finder=lookAhead(()=>picked()?.title || value(),rows)
  const best=()=>picked() ? {session:picked()!,message:value().trim()} : finder.result().best
  const alternatives=()=>finder.choices().filter(c=>c.session.id!==best()?.session.id)
  const voice=askVoice(change,warn)
  let panel!:HTMLDialogElement
  let input!:HTMLTextAreaElement
  let load:AbortController|undefined
  let closed=false
  let queued:{choice:Choice; manual:boolean}|undefined
  const hasText=()=>!!value().trim()
  function reset() {
    queued=undefined
    setWaiting(false)
    warn('')
  }
  function change(text:string) {
    reset()
    expand(false)
    setValue(text)
  }
  function edit(choice:Choice) {
    voice.cancel()
    pick(choice.session)
    change(choice.message)
    input.focus()
    input.setSelectionRange(value().length,value().length)
  }
  function unpick() {
    const title=picked()!.title
    pick(undefined)
    change(title+': '+value())
    input.focus()
    input.setSelectionRange(0,title.length)
  }
  function dictate() {
    if (voice.status()) { voice.finish(); return }
    reset()
    input.blur()
    voice.start(value())
  }
  function commit(choice:Choice) {
    if (closed || document.hidden || !navigator.onLine || quick.blocked()) return
    const session=rows().find(s=>s.id===choice.session.id)
    if (!session || !canRoute(session) || session.title!==choice.session.title || failed()) {
      warn('That chat changed. Check the destination and try again.')
      return
    }
    finder.prime(session.id)
    if (choice.message) quick.send(session,choice.message)
    else quick.open(session)
  }
  function submit(manual?:Choice) {
    if (closed || waiting() || !hasText() || document.hidden) return
    if (voice.status()) { voice.finish(); return }
    voice.cancel()
    if (!navigator.onLine) { warn('You’re offline. Your request is still here.'); return }
    const choice=manual || best()
    if (!choice) { expand(true); input.focus(); return }
    if (loading()) {
      queued={choice,manual:!!manual}
      setWaiting(true)
    } else commit(choice)
  }
  async function refresh() {
    load?.abort()
    const ac=load=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),8000)
    setLoading(true)
    setFailed(false)
    try {
      const data=await fetchSessions('',2000,{signal:ac.signal})
      if (closed || ac!==load) return
      if (ac.signal.aborted) throw new Error("Chat lookup timed out")
      if (!Array.isArray(data.sessions)) throw new Error('Empty chat directory')
      setRows(data.sessions)
      setLoading(false)
      if (!queued) return
      const {choice,manual}=queued
      reset()
      if (document.hidden) return
      if (manual) { commit(choice); return }
      const fresh=best()
      // A late directory refresh must never redirect an Enter to a
      // different chat or change what will be delivered.
      if (choice.session.id!==fresh?.session.id || choice.message!==fresh.message ||
          choice.session.title!==fresh.session.title) {
        warn('The matches changed. Check the chat and press Enter again.')
      } else commit(choice)
    } catch (e) {
      if (closed || ac!==load) return
      console.warn('[ask] chat directory unavailable')
      reset()
      setFailed(true)
      setLoading(false)
    } finally { clearTimeout(timeout) }
  }
  createEffect(()=>{
    value()
    queueMicrotask(()=>{
      if (closed) return
      input.style.height='auto'
      input.style.height=input.scrollHeight+'px'
    })
  })
  onMount(()=>{
    const vp=window.visualViewport
    const resize=()=>{
      if (!vp) return
      panel.style.setProperty('--visual-height',vp.height+'px')
      panel.style.setProperty('--visual-top',vp.offsetTop+'px')
    }
    panel.showModal()
    resize()
    vp?.addEventListener('resize',resize)
    vp?.addEventListener('scroll',resize)
    input.focus()
    void refresh()
    const hide=()=>{
      if (!document.hidden) return
      voice.cancel()
      reset()
    }
    document.addEventListener('visibilitychange',hide)
    onCleanup(()=>{
      closed=true
      load?.abort()
      document.removeEventListener('visibilitychange',hide)
      vp?.removeEventListener('resize',resize)
      vp?.removeEventListener('scroll',resize)
      panel.close()
    })
  })
  const action=()=>waiting() ? 'Checking chat' : !best() ? 'Show matching chats' :
    (best()!.message ? 'Send to ' : 'Open ')+best()!.session.title
  const row=(c:Choice,primary=false)=>{
    const s=c.session
    return <div class="ask-pick">
      <div class="quick-row">
        <span class="quick-name">
          <small>{primary ? c.message ? 'Send to' : 'Open chat' :
            (c.evidence ? c.evidence+(c.evidence===1?' message':' messages')+' · ' : '')+s.agent+' · '+shortTime(s.updatedAt)+' · '+s.id.slice(0,6)}</small>
          <strong>{s.title}</strong>
        </span>
      </div>
      <button type="button" class="ask-open" aria-label={'Open '+s.title+' without sending'}
        disabled={waiting() || failed() || !!voice.status()} onClick={()=>submit({...c,message:''})}>Open</button>
      <Show when={!primary && c.message}>
        <button type="button" class="ask-send" aria-label={'Send to '+s.title}
          disabled={waiting() || failed() || !!voice.status()} onClick={()=>submit(c)}>Send</button>
      </Show>
    </div>
  }
  return <dialog ref={panel} class="quick-dialog ask-dialog" aria-label="Ask"
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{ e.preventDefault(); quick.close() }}
    onMouseDown={e=>{
      if (document.activeElement===input && e.target.closest('button')) e.preventDefault()
    }}
    onClick={e=>{ if (e.target===panel) quick.close() }}>
    <section class="quick-box ask-box">
      <header><span><ActionIcon name="ask" size={18}/>Ask</span>
        <Show when={voice.status()}><small class="ask-speaking" role="status">{voice.status()}</small></Show>
        <button type="button" aria-label="Close Ask" onClick={quick.close}><ActionIcon name="close" size={21}/></button>
      </header>
      <form class="quick-entry" onSubmit={e=>{ e.preventDefault(); submit() }}>
        <textarea ref={input} rows={1} aria-label="Your request" enterkeyhint="go" autocomplete="off"
          placeholder="What do you need?" value={value()}
          onInput={e=>{ voice.cancel(); change(e.currentTarget.value) }}
          onKeyDown={e=>{
            if (e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229) {
              e.preventDefault()
              submit()
            }
          }}/>
        <button type="button" aria-label={voice.status()?'Stop dictation':'Dictate request'}
          aria-pressed={!!voice.status()} onClick={dictate}>
          <Show when={voice.status()} fallback={<ActionIcon name="mic" size={21}/>}><ActionIcon name="stop" size={18}/></Show>
        </button>
        <button type="submit" class="quick-go" disabled={!hasText() || waiting() || failed() || !!voice.status()}
          aria-label={action()} title={action()}>
          <Show when={!waiting()} fallback={<ActionIcon name="busy" class="quick-spin" size={18}/>}>
            <Show when={best()?.message} fallback={<ActionIcon name="open" size={21}/>}><ActionIcon name="send" size={21}/></Show>
          </Show>
        </button>
      </form>
      <Show when={failed()}><div role="alert" class="quick-warning">Couldn’t check your chats.
        <button type="button" onClick={()=>void refresh()}>Retry</button></div></Show>
      <Show when={warning()}><div role="alert" class="quick-warning">{warning()}</div></Show>
      <div class="quick-results">
        <Show when={hasText()} fallback={<p>Type or speak to find a chat. Search terms may go to this Feather server as you type.</p>}>
          <div aria-live="polite">
            <Show when={best()} keyed>{c=>
              <>
                {row(c,true)}
                <Show when={c.message && c.message!==value().trim()}>
                  <button type="button" class="quick-edit" aria-label="Edit outgoing message" onClick={()=>edit(c)}><span>{c.message}</span></button>
                </Show>
                <Show when={picked()}>
                  <button type="button" class="ask-more" onClick={unpick}>Change destination</button>
                </Show>
              </>
            }</Show>
          </div>
          <Show when={best() && !picked() && alternatives().length}>
            <button type="button" class="ask-more" aria-expanded={expanded()} onClick={()=>expand(!expanded())}>
              Other matches {expanded()?<ActionIcon name="up" size={16}/>:<ActionIcon name="down" size={16}/>}
            </button>
          </Show>
          <Show when={!best() || expanded()}>
            <Show when={!best()}>
              <p role="status">{finder.searching() || loading() ? 'Finding the chat…' : finder.missed() ? 'Couldn’t check older messages.' :
                alternatives().length ? 'Which chat?' : 'Add a name or a detail from the conversation.'}</p>
            </Show>
            <For each={alternatives().slice(0,expanded()?6:3)}>{c=>row(c)}</For>
          </Show>
        </Show>
      </div>
    </section>
  </dialog>
}
