import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js'
import { fetchMessages, fetchSessions, type SessionItem } from '../api'
import { chatSnapshotCache, type CachedChatSnapshot } from '../lib/chatCache'
import { askIndex, askMatches, withEvidence } from './askMatch'

// Match on every input event. Only a stable, unresolved topic needs a
// transcript search. Scroll position, inbox, drafts and agents stay untouched.
export function lookAhead(text:Accessor<string>, rows:Accessor<SessionItem[]>) {
  const index=createMemo(()=>askIndex(rows()))
  const result=createMemo(()=>askMatches(text(),index()))
  const target=createMemo(()=>result().best?.session.id)
  const topic=createMemo(()=>result().terms.join(' '))
  const [hits,setHits]=createSignal<SessionItem[]>([])
  const [searching,setSearching]=createSignal(false)
  const [missed,setMissed]=createSignal(false)
  const choices=createMemo(()=>withEvidence(result(),index(),hits()))
  let preview: { id:string; snap:CachedChatSnapshot } | undefined
  const recent=new Map<string,SessionItem[]>()
  function prime(id:string) {
    if (preview?.id===id && Date.now()-preview.snap.cachedAt < 30_000)
      chatSnapshotCache.prime(id,preview.snap)
  }
  createEffect(()=>{
    const id=target()
    preview=undefined
    if (!id) return
    const ac=new AbortController()
    const timer=setTimeout(async()=>{
      if (document.hidden || !navigator.onLine) return
      try {
        const page=await fetchMessages(id,16,0,{signal:ac.signal})
        if (!ac.signal.aborted && id===target()) preview={id,snap:{...page,cachedAt:Date.now()}}
      } catch (e) {
        if (!ac.signal.aborted) console.warn('[ask] preview unavailable, opening normally')
      }
    },140)
    onCleanup(()=>{ clearTimeout(timer); ac.abort() })
  })
  createEffect(()=>{
    const term=topic()
    setMissed(false)
    setHits([])
    setSearching(!!term)
    if (!term) return
    const ac=new AbortController()
    async function lookup(q:string) {
      const cached=recent.get(q)
      if (cached) return cached
      const {sessions}=await fetchSessions(q,60,{signal:ac.signal})
      if (!Array.isArray(sessions)) throw new Error('Invalid search response')
      if (!ac.signal.aborted) {
        if (recent.size>=16) recent.delete(recent.keys().next().value!)
        recent.set(q,sessions)
      }
      return sessions
    }
    let limit: ReturnType<typeof setTimeout> | undefined
    const timer=setTimeout(async()=>{
      if (document.hidden || !navigator.onLine) { setSearching(false); return }
      limit=setTimeout(()=>{ setMissed(true); setSearching(false); ac.abort() },5000)
      try {
        let found=await lookup(term)
        // Different messages may hold different clues. Try one distinctive
        // word when no single message contained them all.
        if (!ac.signal.aborted && !found.length && term.includes(' ')) found=await lookup(term.split(' ')[0])
        if (!ac.signal.aborted && !found.length && term.includes('-')) found=await lookup(term.split('-').at(-1)!)
        if (!ac.signal.aborted) setHits(found)
      } catch (e) {
        if (!ac.signal.aborted) { console.warn('[ask] message lookup failed'); setMissed(true) }
      } finally {
        clearTimeout(limit)
        if (!ac.signal.aborted) setSearching(false)
      }
    },260)
    onCleanup(()=>{ clearTimeout(timer); clearTimeout(limit); ac.abort() })
  })
  return {result,choices,prime,searching,missed}
}
