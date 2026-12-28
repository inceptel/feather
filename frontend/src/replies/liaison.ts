import { hasToday } from '../lib/navigation'
import { fetchPrefs, type SessionItem } from '../api'
import { agentNotice } from '../lib/agentNotice'
import { mountPrefix } from '../lib/path'
import { directChat, preference, type ContextNote } from './format'
import { createMemo, createSignal, onCleanup, onMount, type Accessor } from 'solid-js'

type Feature = 'typing' | 'sidecars'
const prefix = () => 'feather.helpers.1.' + mountPrefix() + '.'
const key = (feature:Feature, id:string) => prefix() + feature + '.' + id
const [revision, refresh] = createSignal(0)
const update = () => refresh(n => n + 1)
const unavailableKeys = new Set<string>()
let warned = false
function warn() {
  if (!warned) console.warn('[chat] helper preferences unavailable')
  warned = true
}

function optedIn(feature:Feature, id:string) {
  revision()
  const name = key(feature,id)
  try { return !!id && !unavailableKeys.has(name) && localStorage.getItem(name) === 'on' }
  catch { warn(); return false }
}

// Permission belongs to this chat and this browser. No global prompt edits.
export function helperPreference(feature:Feature, session:Accessor<string>) {
  const [unavailable, setUnavailable] = createSignal(false)
  const enabled = createMemo(() => !unavailable() && optedIn(feature, session()))
  function change(on:boolean) {
    const storageKey = key(feature,session())
    try {
      if (on) localStorage.setItem(storageKey, 'on')
      else localStorage.setItem(storageKey, 'off')
      unavailableKeys.delete(storageKey)
    } catch {
      unavailableKeys.add(storageKey)
      setUnavailable(true)
      warn()
    }
    update()
  }
  onMount(() => {
    const sync = (e:StorageEvent) => { if (!e.key || e.key.startsWith(prefix())) update() }
    window.addEventListener('storage',sync)
    onCleanup(() => window.removeEventListener('storage',sync))
  })
  return {enabled,change,unavailable}
}

// New chat processes get the owner's preference at launch. Existing processes
// retain their old system prompt. Bring them up to date on the first ordinary
// send, never by starting a new turn or delaying an actual message.
const notified=new Set<string>()
const sentKey=(id:string)=>'feather.liaison.1.'+id
let active=false
export function loadLiaison() {
  if (!hasToday()) return
  void fetchPrefs().then(p=>{active=typeof p.content==='string' && p.content.includes(preference)})
    .catch(()=>{console.warn('[chat] saved chat preference unavailable')})
}

function personalReminder(s:SessionItem | undefined | null,id:string,text:string) {
  if (!active || !s || s.id!==id || !directChat(s) || !(s.isActive || s.hasTmux) || notified.has(id)) return false
  if (!text.trim() || /^\s*(?:\/|!|<send_user_message_question_reply>)/.test(text) || agentNotice(text)) return false
  try {return !localStorage.getItem(sentKey(id))}
  catch {return true}
}

export function preferenceSent(id:string) {
  notified.add(id)
  try {localStorage.setItem(sentKey(id),'1')}
  catch {console.warn('[chat] applied preference remembered in this window only')}
}

export function routingPreference(s:SessionItem | undefined | null,id:string,text:string):ContextNote['liaison'] {
  if (!s || s.id!==id || !directChat(s) || !text.trim() ||
      /^\s*(?:\/|!|<send_user_message_question_reply>)/.test(text) || agentNotice(text)) return
  if (optedIn('sidecars', id)) return 'helper'
  try { if (localStorage.getItem(key('sidecars',id))==='off') return }
  catch { warn() }
  return personalReminder(s,id,text) || undefined
}
