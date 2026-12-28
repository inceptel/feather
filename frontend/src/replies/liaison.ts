import { createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import type { SessionItem } from '../api'
import { agentNotice } from '../lib/agentNotice'
import { mountPrefix } from '../lib/path'
import { directChat, type ContextNote } from './format'

type Feature = 'typing' | 'sidecars'
const key = (feature:Feature, version = 2) => 'feather.helpers.' + version + '.' + mountPrefix() + '.' + feature
const [revision, refresh] = createSignal(0)
const update = () => refresh(n => n + 1)
const unavailable = new Set<Feature>()

function fail(feature:Feature) {
  if (!unavailable.has(feature)) console.warn('[chat] helper preference unavailable', feature)
  unavailable.add(feature)
  return false
}

function optedIn(feature:Feature) {
  if (unavailable.has(feature)) return false
  try {
    const saved = localStorage.getItem(key(feature))
    if (saved !== null) return saved === 'on'
    // Carry a choice across from any chat on this mount, once. An explicit
    // "off" in the new setting always wins, even when old tabs are open.
    const prefix = key(feature, 1) + '.'
    const on = Object.keys(localStorage).some(k => k.startsWith(prefix) && localStorage.getItem(k) === 'on')
    localStorage.setItem(key(feature), on ? 'on' : 'off')
    return on
  } catch { return fail(feature) }
}

export function helperPreference(feature:Feature) {
  const enabled = createMemo(() => { revision(); return optedIn(feature) })
  function change(input:HTMLInputElement) {
    try { localStorage.setItem(key(feature), input.checked ? 'on' : 'off') }
    catch { input.checked = fail(feature) }
    update()
  }
  onMount(() => {
    const sync = (e:StorageEvent) => { if (!e.key || e.key === key(feature)) update() }
    window.addEventListener('storage', sync)
    onCleanup(() => window.removeEventListener('storage', sync))
  })
  return { enabled, change, unavailable: () => { revision(); return unavailable.has(feature) } }
}

export function routingPreference(s:SessionItem | undefined | null,id:string,text:string):ContextNote['liaison'] {
  if (!s || s.id!==id || !directChat(s) || !text.trim() ||
      /^\s*(?:\/|!|<send_user_message_question_reply>)/.test(text) || agentNotice(text)) return
  if (optedIn('sidecars')) return 'helper'
}
