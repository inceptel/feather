import { mountPrefix } from '../lib/path'
import { createSignal, createMemo, createContext, onCleanup, onMount, useContext, type Accessor } from 'solid-js'
import { needsPreference } from './liaison'
import type { SessionItem } from '../api'
import { quote, validQuote, type ContextNote, type Quoted } from './format'
import { warnStorage } from '../lib/drafts'

type Mark = { id:string; pending?:string }
const marksKey = (sid:string) => 'feather.thumbs.'+mountPrefix()+'.'+sid
const replyKey = (sid:string) => 'feather.reply.'+mountPrefix()+'.'+sid
function loadMarks(sid:string):Mark[] {
  try {
    const saved=JSON.parse(localStorage.getItem(marksKey(sid)) || '[]')
    if (Array.isArray(saved)) return saved.filter(m=>typeof m?.id==='string' && (!m.pending || validQuote({id:m.id,text:m.pending})))
  } catch (e) { warnStorage(e) }
  return []
}
function loadQuote(sid:string) {
  try {
    const value=JSON.parse(sessionStorage.getItem(replyKey(sid)) || 'null')
    if (validQuote(value)) return value
  } catch (e) { warnStorage(e) }
}
function writeQuote(sid:string, q?:Quoted) {
  try {
    if (q) sessionStorage.setItem(replyKey(sid),JSON.stringify(q))
    else sessionStorage.removeItem(replyKey(sid))
  } catch (e) { warnStorage(e) }
}

export function createReplies(session:Accessor<string>) {
  // Draft targets are per window like an in-progress send. Completed likes
  // need only a message ID. No reaction by itself can start an agent turn.
  const current=createMemo(()=>{
    const sid=session()
    const [marks,setMarks]=createSignal(loadMarks(sid))
    const [reply,setReply]=createSignal<Quoted|undefined>(loadQuote(sid))
    return {sid,marks,setMarks,reply,setReply}
  })
  let focus:(()=>void)|undefined
  function select(q?:Quoted) {
    const now=current()
    now.setReply(q)
    writeQuote(now.sid,q)
    focus?.()
  }
  function save(sid:string, marks:Mark[]) {
    if (current().sid===sid) current().setMarks(marks)
    try {
      if (marks.length) localStorage.setItem(marksKey(sid),JSON.stringify(marks))
      else localStorage.removeItem(marksKey(sid))
    } catch (e) { warnStorage(e) }
  }
  function toggle(id:string,text:string) {
    const {marks,sid}=current()
    const rest=marks().filter(m=>m.id!==id)
    if (rest.length===marks().length) rest.push({id,pending:quote(id,text,150).text})
    save(sid,rest)
  }
  function prepare(sid:string, session?:SessionItem|null, message="") {
    const now=current()
    const replyTo=now.sid===sid ? now.reply() : undefined
    const likes=now.sid===sid ? now.marks().filter(m=>!!m.pending).slice(0,8).map(m=>({id:m.id,text:m.pending!})) : []
    const note:ContextNote={}
    if (needsPreference(session,sid,message)) note.liaison=true
    if (replyTo) note.replyTo=replyTo
    if (likes.length) note.thumbsUp=likes
    const sent=()=>{
      if (replyTo) {
        const saved=loadQuote(sid)
        if (saved?.id===replyTo.id && saved.text===replyTo.text) writeQuote(sid)
        if (current().sid===sid && current().reply()===replyTo) current().setReply(undefined)
      }
      if (likes.length) {
        const marks=current().sid===sid ? current().marks() : loadMarks(sid)
        save(sid,marks.map(m=>likes.some(q=>q.id===m.id && q.text===m.pending) ? {id:m.id} : m))
      }
    }
    return {note,sent}
  }
  onMount(()=>{
    const sync=(e:StorageEvent)=>{
      const now=current()
      if (e.key===marksKey(now.sid) || e.key===null) now.setMarks(loadMarks(now.sid))
    }
    window.addEventListener('storage',sync)
    onCleanup(()=>window.removeEventListener('storage',sync))
  })
  const marked=createMemo(()=>new Set(current().marks().map(m=>m.id)))
  return {
    liked:(id:string)=>marked().has(id),toggle,select,prepare,reply:()=>current().reply(),
    bind(fn:()=>void) {focus=fn; onCleanup(()=>{if(focus===fn)focus=undefined})},
  }
}
export const Replies=createContext<ReturnType<typeof createReplies>>()
export const useReplies=()=>useContext(Replies)
