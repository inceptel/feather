import { createEffect, createSignal, onCleanup, type Accessor } from 'solid-js'
import { fetchChatModels, type ChatModel, type SessionItem } from '../api'
import { sessionPattern } from './navigation'

type Models = Record<string, ChatModel>

// Never block the conversation or the directory on model discovery. Share
// one batch across the visible app instead of loading a terminal per row.
export function createChatModels(rows: Accessor<SessionItem[]>, selected: Accessor<string|null>, tab: Accessor<string>, paused?: Accessor<boolean>) {
  const [values,setValues]=createSignal<Models>({})
  const [visible,setVisible]=createSignal(!document.hidden)
  const visibility=()=>setVisible(!document.hidden)
  document.addEventListener('visibilitychange',visibility)
  onCleanup(()=>document.removeEventListener('visibilitychange',visibility))

  createEffect(()=>{
    if (paused?.() || !visible() || tab()==='read') return
    const focus=selected()
    const sessions=rows()
    const live=sessions.filter(s=>s.hasTmux || s.isActive).map(s=>s.id)
    const ids=[...new Set(focus ? [focus,...live] : live)].filter(id=>sessionPattern.test(id))
    const watch=focus && ids[0]===focus && (live.includes(focus) || !sessions.some(s=>s.id===focus))
    if (!ids.length) { setValues({}); return }

    let disposed=false
    let active: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    const update=async (batch: string[])=>{
      const ac=active=new AbortController()
      const timeout=setTimeout(()=>ac.abort(),4500)
      try {
        const next: Models={}
        for(let i=0;i<batch.length;i+=48) {
          const {models}=await fetchChatModels(batch.slice(i,i+48),ac.signal)
          if (disposed || ac.signal.aborted || !models) return
          Object.assign(next,models)
        }
        setValues(prev=>{
          const keep: Models={}
          for (const id of ids) {
            const value=batch===ids || id===focus ? next[id] : prev[id]
            if (value) keep[id]=value
          }
          return keep
        })
      } catch (e) {
        if (!disposed) console.warn('[models] refresh unavailable',e)
      } finally {
        clearTimeout(timeout)
        // The CLI can switch models without a message. The normal session
        // refresh covers the list. Only recheck the foreground chat between
        // those refreshes, including a new chat which may still be starting.
        if (!disposed && watch) timer=setTimeout(()=>void update([focus]),10_000)
      }
    }
    timer=setTimeout(()=>void update(ids),sessions.length ? 35 : 200)
    onCleanup(()=>{ disposed=true; clearTimeout(timer); active?.abort() })
  })
  return (id?:string|null)=>id ? values()[id] : undefined
}
