import { createEffect, createMemo, createSignal, onCleanup, onMount, type Accessor } from 'solid-js'
import type { SessionItem } from '../api'
import { arrangeIcons, candidates, isChatIcon, type ChatIcon } from './chatIcons'

const AUTOMATIC = 'feather.mobile.icons.auto.1'
const PERSONAL = 'feather.mobile.icons.picked.1'
type Choices = Map<string, ChatIcon>

function decode(text: string | null): Choices {
  const values: Choices = new Map()
  if (text) {
    try {
      for (const [id, value] of Object.entries(JSON.parse(text))) {
        if (isChatIcon(value)) values.set(id,value)
      }
    } catch (e) { console.warn('[icons] invalid saved choices',e) }
  }
  return values
}

function load(key: string) {
  try { return decode(localStorage.getItem(key)) }
  catch (e) {
    console.warn('[icons] local preferences unavailable',e)
    return new Map<string,ChatIcon>()
  }
}
function save(key: string, values: Choices) {
  localStorage.setItem(key,JSON.stringify(Object.fromEntries(values)))
}

export function createChatIcons(sessions: Accessor<SessionItem[]>) {
  const [picked,setPicked] = createSignal(load(PERSONAL))
  let cache = load(AUTOMATIC)
  const arranged = createMemo(() => arrangeIcons(sessions(),cache,picked()))

  createEffect(() => {
    const next = arranged().cache
    if (!next.size) return // Still loading. Leave the last successful cache in place.
    const changed = next.size !== cache.size || [...next].some(([key,name]) => cache.get(key) !== name)
    cache = next
    if (changed) {
      try { save(AUTOMATIC,next) }
      catch (e) { console.warn('[icons] keeping automatic choices in memory',e) }
    }
  })
  onMount(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === PERSONAL || e.key === null) setPicked(decode(e.newValue))
    }
    window.addEventListener('storage',sync)
    onCleanup(() => window.removeEventListener('storage',sync))
  })

  function select(id: string, icon?: ChatIcon) {
    const next = decode(localStorage.getItem(PERSONAL))
    if (icon) next.set(id,icon)
    else next.delete(id)
    save(PERSONAL,next)
    setPicked(next)
  }
  const automatic = (id: string, title: string) => arranged().automatic.get(id) || candidates(id,title)[0]
  const custom = (id: string) => picked().get(id)
  const icon = (id: string, title: string) => custom(id) || automatic(id,title)
  return { icon, automatic, custom, select }
}
