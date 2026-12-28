import { createEffect, createSignal, on, onCleanup, onMount, type Accessor } from 'solid-js'
import type { ChatMessage } from '../api'
import { apiUrl } from '../lib/path'
import { helperPreference } from '../replies/liaison'
import { hasToday } from '../lib/navigation'
import { checkedEdits, type Change } from './edits'
import { completed, sample, validSample } from './window'

export type TypingScope = { title:string; messages:ChatMessage[]; reply?:string }
type Span = { start:number; end:number }
type Record = { before:string; after:string; label:string; changes:Change[] }
const preference='feather.typing.enabled.1'
const root='/feather-typing/'
const headers={'X-Feather-Typing':'1'}
// A mounted composer that has verified the personal service owns the
// autocorrect switch. The chat helper panel must not offer a second switch.
const [personalComposers,setPersonalComposers]=createSignal(0)
export const personalTypingActive=()=>personalComposers()>0
function enabledHere() {
  try {return localStorage.getItem(preference)!=='off'} catch {return false}
}

export function typing(
  sid:Accessor<string>, el:()=>HTMLTextAreaElement|undefined, update:(s:string)=>unknown,
  scope:Accessor<TypingScope|undefined>, blocked:Accessor<boolean>,
) {
  const [available,setAvailable]=createSignal(false)
  const [opted,setOpted]=createSignal(enabledHere())
  const [working,setWorking]=createSignal(false)
  const [paused,setPaused]=createSignal(false)
  const [history,setHistory]=createSignal<Record[]>([])
  const chat=helperPreference('typing',sid)
  const enabled=()=>available() ? opted() : chat.enabled()
  const last=()=>history().at(-1)
  let timer:ReturnType<typeof setTimeout>|undefined
  let request:AbortController|undefined
  let composing=false, disposed=false, shortDelay=false
  let previous='',tried='',after=0,skip=0,floor=0,revision=0
  let retryAt=0
  let protectedSpans:Span[]=[]
  function cancel(){
    revision++
    clearTimeout(timer)
    timer=undefined
    request?.abort()
    request=undefined
    setWorking(false)
  }
  function reset(value=el()?.value || ""){
    cancel()
    composing=false
    previous=value
    tried=''
    skip=floor=previous.length
    protectedSpans=[]
    setHistory([])
  }
  createEffect(()=>{
    if (!available()) return
    setPersonalComposers(n=>n+1)
    onCleanup(()=>setPersonalComposers(n=>n-1))
  })
  function usable(){
    const field=el()
    return !disposed && enabled() && !blocked() && !composing && !document.hidden &&
      navigator.onLine && !!field && field.isConnected && document.activeElement===field &&
      field.selectionStart===field.selectionEnd && field.selectionEnd===field.value.length
  }
  function replace(field:HTMLTextAreaElement,value:string,start:number,end:number) {
    const top=field.scrollTop
    field.setRangeText(value,start,end,'preserve')
    previous=field.value
    update(previous)
    const at=previous.length
    field.setSelectionRange(at,at)
    if (top>0) field.scrollTop=top
  }
  // Keep the ranges matching earlier replacements and Undo choices in
  // sync even if a later check fixes another word to their left.
  function protect(start:number,from:string,to:string) {
    const shift=to.length-from.length
    protectedSpans=protectedSpans
      .filter(r=>r.end<=start || r.start>=start+from.length)
      .map(r=>r.start<start?r:{start:r.start+shift,end:r.end+shift})
    protectedSpans.push({start,end:start+to.length})
  }
  function undo(){
    const field=el(), edit=last()
    if(!field || !edit || blocked() || composing || !field.value.startsWith(edit.after)) return
    cancel()
    field.focus({preventScroll:true})
    replace(field,edit.before,0,edit.after.length)
    // Original offsets become valid left to right as we reverse each edit.
    for (const c of edit.changes) protect(c.start,c.to,c.from)
    setHistory(h=>h.slice(0,-1))
    tried=completed(field.value)
  }
  async function check() {
    timer=undefined
    const field=el()
    if (!usable() || !field || request) return
    const prefix=completed(field.value)
    if (!prefix || prefix===tried || prefix.length<=floor || !completed(field.value.slice(skip))) return
    const context=scope()
    if (!context) return
    const part=sample(prefix.slice(skip),context.title,context.messages,context.reply)
    if(!validSample(part)) return
    const start=prefix.length-part.draft.length
    const session=sid(), version=revision
    const ac=request=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),8000)
    tried=prefix
    after=Date.now()+1400
    setWorking(true)
    try{
      const res=await fetch(available() ? root+'check' : apiUrl('/api/typing/check'),{method:'POST',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify(part),signal:ac.signal,cache:'no-store',redirect:'error'})
      if(version!==revision || ac.signal.aborted) return
      if(!res.ok) {
        setPaused(true)
        retryAt=Date.now()+(res.status===429?12_000:25_000)
        return
      }
      const result=await res.json()
      if (version!==revision || ac.signal.aborted || session!==sid() || !usable() || el()!==field ||
          !field.value.startsWith(prefix) || scope()?.reply!==context.reply) return
      setPaused(false)
      const changes=checkedEdits(part,result.edits,available()).map(c=>({...c,start:start+c.start})).filter(c=>
        c.start>=floor && !protectedSpans.some(r=>r.start<c.start+c.from.length && c.start<r.end))
      if(!changes.length) return
      // An accepted edit protects only the words it touched. More context
      // may resolve a missed word earlier in the very same sentence.
      let value=prefix
      for (const c of [...changes].reverse()){
        value=value.slice(0,c.start)+c.to+value.slice(c.start+c.from.length)
        protect(c.start,c.from,c.to)
      }
      const label=changes.length===1 ? changes[0].from+' to '+changes[0].to :
        changes.length+' fixes · '+changes.map(c=>c.to).join(' · ')
      replace(field,value,0,prefix.length)
      setHistory(h=>[...h.slice(-7),{before:prefix,after:value,label,changes}])
      tried=value
    } catch {
      if(version===revision) {setPaused(true);retryAt=Date.now()+20_000}
    } finally {
      clearTimeout(timeout)
      if(request===ac){
        request=undefined
        setWorking(false)
        schedule()
      }
    }
  }
  function schedule() {
    if(request || !usable() || (timer && !shortDelay)) return
    clearTimeout(timer)
    timer=undefined
    const prefix=completed(el()!.value)
    if(!prefix || prefix===tried || prefix.length<=floor) return
    // Skip spending the first request on a short lead-in while someone
    // types the next word. After that, typing never pushes a check back.
    shortDelay=!tried && /^[a-z]{1,4}(?: [a-z]{1,4}){2}$/i.test(prefix)
    timer=setTimeout(()=>void check(),Math.max(shortDelay?380:90,after-Date.now(),retryAt-Date.now()))
  }
  function input(e:InputEvent) {
    const value=(e.currentTarget as HTMLTextAreaElement).value
    update(value)
    if(!enabled()) {previous=value;skip=floor=value.length;return}
    if (!value) {reset();return}
    const paste=/paste|drop|yank/i.test(e.inputType)
    if(!value.startsWith(previous) || paste || e.isComposing || composing) {
      cancel()
      setHistory(h=>h.filter(edit=>value.startsWith(edit.after)))
      protectedSpans=protectedSpans.filter(r=>value.startsWith(previous.slice(0,r.end)))
      if (paste || (skip && !value.startsWith(previous.slice(0,skip)))) skip=value.length
      else skip=Math.min(skip,value.length)
      // Protect hand-edited words, including an override of a correction.
      const caret=el()?.selectionEnd || 0
      floor=Math.max(skip,caret)
      tried=''
    }
    previous=value
    if(!paste && !composing && !e.isComposing) schedule()
  }
  function toggle() {
    if (!available()) { chat.change(!chat.enabled()); return }
    const next=!opted()
    setOpted(next)
    try {localStorage.setItem(preference,next?'on':'off')}
    catch {console.warn('[typing] preference available in this tab only')}
  }
  createEffect(on(()=>[sid(),enabled(),available()],()=>{
    reset()
    after=retryAt=0
    setPaused(false)
  }))
  createEffect(()=>{
    if(!enabled() || blocked()) cancel()
  })
  onMount(()=>{
    const hide=()=>{if(document.hidden)cancel()}
    document.addEventListener('visibilitychange',hide)
    onCleanup(()=>document.removeEventListener('visibilitychange',hide))
    if(!hasToday()) return
    const ac=new AbortController()
    const timeout=setTimeout(()=>ac.abort(),4000)
    void fetch(root+'available',{headers,cache:'no-store',signal:ac.signal,redirect:'error'})
      .then(async r=>r.ok && r.headers.get('content-type')?.includes('application/json') && (await r.json()).enabled===true)
      .then(yes=>{if(!disposed && yes) setAvailable(true)})
      .catch(()=>{/* Optional personal feature. Text remains fully editable. */})
      .finally(()=>clearTimeout(timeout))
    const storage=(e:StorageEvent)=>{if(e.key===preference)setOpted(enabledHere())}
    window.addEventListener('storage',storage)
    onCleanup(()=>{
      ac.abort()
      window.removeEventListener('storage',storage)
    })
  })
  onCleanup(()=>{disposed=true;cancel()})
  return {available,enabled,working,paused,input,undo,last,toggle,cancel,reset,
    compose(){composing=true;cancel()},
    composed(){composing=false; previous=el()?.value||''},
  }
}
export type Typing = ReturnType<typeof typing>
