import { createEffect, createSignal, onCleanup, onMount, type Accessor } from 'solid-js'
import { fetchSessions, sendMessage, type SessionItem } from '../api'
import { routingPreference, preferenceSent } from '../replies/liaison'
import { mountPrefix } from '../lib/path'
import { withNote, type ContextNote } from '../replies/format'
import { canRoute } from './match'

type Mode = 'type' | 'voice' | 'ask'
type Dispatch = { id: string; title: string; key: string; text: string; at: number; liaison?: ContextNote['liaison']; body?: string }
type Status = { note: Dispatch; stage: 'sending'|'resuming'|'submitted'|'error'; error?: string }
type Send = (id: string, text: string, key: string) => Promise<void>
const storage = 'feather.quick.pending.1'+mountPrefix()

// Only an unresolved send survives a reload in this window. A reload never
// sends anything. Retry uses the same server receipt, even after losing Wi-Fi.
function pending(): Status | undefined {
  try {
    const value = sessionStorage.getItem(storage)
    if (!value) return
    const note: Dispatch = JSON.parse(value)
    if (typeof note.id==='string' && (note.body===undefined || typeof note.body==='string') && typeof note.text === 'string' && typeof note.title === 'string' &&
        /^quick-[0-9a-f-]{36}$/.test(note.key) && Date.now()-note.at < 86_400_000) {
      return { note,stage:'error',error:'Check the chat before retrying. Delivery wasn’t confirmed.' }
    }
    sessionStorage.removeItem(storage)
  } catch (e) { console.warn('[quick] could not recover the last send') }
}
function remember(note?: Dispatch) {
  try {
    if (note) sessionStorage.setItem(storage,JSON.stringify(note))
    else sessionStorage.removeItem(storage)
  } catch (e) { console.warn('[quick] send status only available in this window') }
}

export function createQuickSend(openChat: (session: SessionItem) => void, refresh: () => void, smart = false) {
  const [mode,setMode] = createSignal<Mode>()
  const [status,setStatus] = createSignal<Status | undefined>(pending())
  let visible: { id: string; send: Send; reload: () => void } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const busy = () => status()?.stage==='sending' || status()?.stage==='resuming'
  const blocked = () => busy() || status()?.stage==='error'
  function close() { setMode(undefined) }
  function launch(next: Mode = 'type') {
    if (!blocked() && !mode()) setMode(next)
  }
  function open(s: SessionItem) {
    if (blocked() || !canRoute(s)) return
    close()
    openChat(s)
    // Reconcile a search hit with the regular directory's complete metadata.
    refresh()
  }
  function dismiss() {
    if (busy()) return
    clearTimeout(timer)
    remember()
    setStatus(undefined)
  }

  // Register after the view's history/stream effect, before the first await.
  // An in-flight job keeps its own destination if the user switches away.
  function connect(id: Accessor<string|null>, send: Send, reload: () => void) {
    createEffect(() => {
      const current = id()
      if (!current) return
      const binding = { id:current, send, reload }
      visible = binding
      onCleanup(() => { if (visible === binding) visible=undefined })
    })
  }
  async function deliver(note: Dispatch, retry: boolean) {
    try {
      // The first attempt may already be visible or even answered. On
      // retry, refresh from the receipt instead of adding a second bubble.
      const text=note.body ?? (note.liaison ? withNote(note.text,{liaison:note.liaison}) : note.text)
      if (!retry && visible?.id === note.id) await visible.send(note.id,text,note.key)
      else if (!(await sendMessage(note.id,text,note.key))?.ok) throw new Error('Send not confirmed.')
      if (note.liaison===true) preferenceSent(note.id)
    } catch (e) {
      setStatus({ note,stage:'error',error: e instanceof Error ? e.message : 'Delivery wasn’t confirmed.' })
      return
    }
    remember()
    setStatus({ note,stage:'submitted' })
    timer=setTimeout(dismiss,2500)
    if (retry && visible?.id===note.id) visible.reload()
    refresh()
  }

  function send(s: SessionItem, text: string, previous?: Dispatch) {
    if (busy() || !text.trim() || !canRoute(s)) return
    const note = previous || { id:s.id,title:s.title,key:'quick-'+crypto.randomUUID(),text:text.trim(),at:Date.now(),liaison:routingPreference(s,s.id,text) }
    if (note.id !== s.id) return
    clearTimeout(timer)
    // Preserve the same receipt and complete message if delivery is uncertain.
    note.body ??= note.liaison ? withNote(note.text,{liaison:note.liaison}) : note.text
    remember(note)
    close()
    setStatus({ note,stage: s.hasTmux || s.isActive ? 'sending':'resuming' })
    openChat(s)
    // Let Solid mount the target's composer. No transcript or terminal wait.
    queueMicrotask(() => void deliver(note,!!previous))
  }

  async function retry() {
    const last = status()
    if (!last || last.stage!=='error') return
    const note=last.note
    setStatus({ note,stage:'sending' })
    try {
      const {sessions} = await fetchSessions('',2000,{signal:AbortSignal.timeout(10_000)})
      const s = sessions.find(s=>s.id===note.id && canRoute(s))
      if (!s || s.title!==note.title || Date.now()-note.at>86_400_000) throw new Error('Open the chat to check this message.')
      if (document.hidden) { setStatus(last); return }
      setStatus(last)
      send(s,note.text,note)
    } catch (e) {
      setStatus({ note,stage:'error',error: e instanceof Error ? e.message : 'Couldn’t locate this chat.' })
    }
  }

  onMount(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (mode() || blocked()) return
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase()!=='k' || e.isComposing ||
          document.querySelector('dialog[open],.modal-backdrop,.viewer-full,.md-table-modal,.terminal-host') ||
          (e.target instanceof Element && e.target.closest('.terminal-host'))) return
      e.preventDefault()
      e.stopPropagation()
      launch(e.shiftKey ? 'ask' : 'type')
    }
    const route = () => {
      const ask = location.hash === '#ask'
      if (location.hash === '#quick' || ask || (smart && location.hash === '#friend')) {
        history.replaceState(null,'',location.pathname+location.search)
        launch(ask ? 'ask' : 'type')
      } else close()
    }
    route()
    window.addEventListener('keydown',shortcut,true)
    window.addEventListener('hashchange',route)
    window.addEventListener('popstate',close)
    onCleanup(() => {
      clearTimeout(timer)
      window.removeEventListener('keydown',shortcut,true)
      window.removeEventListener('hashchange',route)
      window.removeEventListener('popstate',close)
    })
  })
  return { smart, mode, launch, close, open, send, status, busy, blocked, retry, dismiss, connect }
}
export type QuickSend = ReturnType<typeof createQuickSend>
