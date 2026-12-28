import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import { apiUrl } from '../lib/path'
import { createChatModels } from '../lib/chatModels'
import { createMailbox } from '../lib/inboxMailbox'
import { fetchSessions, fetchPins, setPin, type SessionItem, type PinMeta } from '../api'
import { createChatIcons } from './chatIconState'
import { readRoute, routeHash, type Route, type ChatPage } from './routes'
import { blankWorkspace, closeChild, compactWorkspace, latestChild, openChild, parseWorkspace, persistable, resourceKey, visit, type Resource, type Workspace, type Group } from './workspace'

const STORAGE = 'feather.mobile.workspace.1'

export function createDesk(notify: (text: string, undo?: () => void) => void) {
  function read() {
    try { return parseWorkspace(localStorage.getItem(STORAGE)) }
    catch (error) {
      console.warn('[workspace] cannot load saved tabs', error)
      notify('Saved tabs couldn’t be read on this device.')
      return blankWorkspace()
    }
  }
  const [ws, setWs] = createSignal<Workspace>(read())
  const [route, setRoute] = createSignal<Route>(readRoute(location.hash))
  const sid = createMemo(() => route().sid || null)
  const fromInbox = createMemo(() => !!route().sid && !!history.state?.fromInbox)
  const group = createMemo(() => ws().groups.find(g => g.id === sid()))
  const child = createMemo(() => group()?.tabs.find(t => t.id === route().child))
  let failed = false

  function update(fn: (old: Workspace) => Workspace) {
    // Sync other windows via storage events. Keep temporary, signed URLs
    // only in this window.
    const current = untrack(ws)
    const next = fn(current)
    if (next === current) return
    setWs(next)
    try { localStorage.setItem(STORAGE, JSON.stringify(compactWorkspace(next))) }
    catch (error) {
      if (!failed) {
        console.warn('[workspace] unable to save', error)
        notify('Tab changes only last until you close this window.')
      }
      failed = true
    }
  }
  const edit = (id: string, fn: (g: Group) => Group) => update(v => ({
    ...v, groups: v.groups.map(g => g.id === id ? fn(g) : g),
  }))

  function go(next: Route, replace = false) {
    const hash = routeHash(next)
    if (location.hash !== hash) {
      const previous = untrack(route)
      const state = next.sid && (previous.home === 'inbox' || previous.sid === next.sid && untrack(fromInbox))
        ? { fromInbox: true } : null
      if (replace) history.replaceState(state, '', hash)
      else history.pushState(state, '', hash)
    }
    setRoute(next)
  }
  const chat = (id: string, page: ChatPage = 'chat', tab?: string) => go({ sid: id, page, child: tab })
  function selectTab(id: string, tab: string) {
    const file = group()?.tabs.find(t => t.id === tab)
    if (file && group()?.tabs.at(-1) !== file) edit(id, g => latestChild(g, file))
    chat(id, 'read', tab)
  }
  function show(id: string, r: Resource, parent?: string) {
    const before = untrack(ws)
    const active = visit(before, id, Date.now())
    const { group, tab } = openChild(active.groups[0], r, crypto.randomUUID(), parent)
    batch(() => {
      update(() => ({ ...active, groups: [group, ...active.groups.slice(1)] }))
      chat(id, 'read', tab.id)
    })
  }
  function markSeen(id: string, stamp: number) {
    if (!stamp || untrack(ws).seen[id] === stamp) return
    update(v => ({ ...v, seen: { ...v.seen, [id]: stamp } }))
  }
  function savePosition(id: string, tabId: string, position: number) {
    if (!Number.isFinite(position) || position < 0) return
    const prior = untrack(ws).groups.find(g => g.id === id)?.tabs.find(t => t.id === tabId)
    if (!prior || (prior.position ?? 0) === position) return
    edit(id, g => ({ ...g, tabs: g.tabs.map(t => t.id === tabId ? { ...t, position } : t) }))
  }
  function closeAll(id: string) {
    const saved = group()?.tabs
    if (!saved?.length) return
    edit(id, g => ({ ...g, tabs: [] }))
    notify('Closed ' + saved.length + (saved.length === 1 ? ' file' : ' files'), () => edit(id, g => {
      // Keep anything opened while Undo was visible, including in another window.
      const current = new Set(g.tabs.map(resourceKey))
      return { ...g, tabs: [...saved.filter(t => !current.has(resourceKey(t))), ...g.tabs] }
    }))
  }
  function close(id: string, tabId: string) {
    const current = child()
    if (sid() === id && tabId === current?.id) {
      go({ sid: id, page: current.parent ? 'read' : 'chat', child: current.parent }, true)
    }
    edit(id, g => closeChild(g, tabId))
  }
  createEffect(() => {
    const id = sid()
    if (id) update(v => visit(v, id, Date.now()))
  })
  createEffect(() => {
    const r = route()
    if (r.sid && r.page === 'read' && !child()) {
      // A closed child in the browser's Back stack is never re-created.
      go({ sid: r.sid, page: 'chat' }, true)
    }
  })
  onMount(() => {
    const sync = () => {
      const next = readRoute(location.hash)
      if (routeHash(route()) !== routeHash(next)) setRoute(next)
    }
    const storage = (e: StorageEvent) => {
      if (e.key !== STORAGE || failed) return
      const next = read()
      for (const g of ws().groups) {
        const ephemeral = g.tabs.filter(t => !persistable(t))
        if (!ephemeral.length) continue
        const saved = next.groups.find(x => x.id === g.id)
        if (saved) saved.tabs.push(...ephemeral)
        else next.groups.push({ ...g, tabs: ephemeral })
      }
      setWs(next)
    }
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
    window.addEventListener('storage', storage)
    onCleanup(() => {
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('popstate', sync)
      window.removeEventListener('storage', storage)
    })
  })
  return { ws, route, sid, fromInbox, group, child, go, chat, show, close, closeAll, selectTab, markSeen, savePosition }
}
export type Desk = ReturnType<typeof createDesk>

export function createDirectory(desk: Desk) {
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  const inbox = createMailbox(desk.sid)
  const [leaving, setLeaving] = createSignal(false)
  const icons = createChatIcons(sessions)
  const [pins, setPins] = createSignal<Record<string, PinMeta>>({})
  const [error, setError] = createSignal('')
  const [pinsError, setPinsError] = createSignal('')
  const [pending, setPending] = createSignal(true)
  const [clock, setClock] = createSignal(Date.now())
  const byId = createMemo(() => new Map(sessions().map(s => [s.id, s])))
  const get = (id?: string) => id ? byId().get(id) : undefined
  const modelFor = createChatModels(() => {
    const current = get(desk.sid() || undefined)
    return current ? [current] : []
  }, desk.sid, () => desk.route().page || 'chats', leaving)
  const pinned = (id: string) => !!pins()[id]?.pinned
  let active: AbortController | undefined
  let pinsVersion = 0
  let scheduled: ReturnType<typeof setTimeout> | undefined
  async function refresh() {
    if (leaving()) return
    active?.abort()
    const c = active = new AbortController()
    const timeout = setTimeout(() => c.abort(), 15000)
    try {
      const result = await fetchSessions('', 2000, { signal: c.signal, includeArchived: true })
      if (c !== active) return
      if (!Array.isArray(result.sessions)) throw new Error('Sign-in may have expired')
      setSessions(result.sessions)
      setClock(Date.now())
      setError('')
    } catch (e) {
      if (c !== active) return
      console.warn('[library] could not refresh chats', e)
      setError('Can’t reach your chats. Check your connection or sign in again.')
    } finally {
      clearTimeout(timeout)
      if (c === active) { setPending(false); active = undefined }
    }
  }
  function schedule() {
    if (scheduled || document.hidden || leaving()) return
    scheduled = setTimeout(() => { scheduled = undefined; if (!document.hidden) void refresh() }, 500)
  }
  async function updatePins(id?: string) {
    const version = ++pinsVersion
    try {
      const data = await (id ? setPin(id, !pinned(id)) : fetchPins())
      if (version !== pinsVersion) return
      setPins(data)
      setPinsError('')
    } catch (e) {
      console.warn('[library] pins unavailable', e)
      setPinsError('Couldn’t update pins.')
      if (id) throw e
    }
  }
  function include(session: SessionItem) {
    setSessions(prev => [session, ...prev.filter(s => s.id !== session.id)])
  }
  function reload() { void refresh(); void inbox.refresh(); void updatePins() }
  onMount(() => {
    void refresh()
    void updatePins()
    // WebKit can reject a delayed fetch between beforeunload and pagehide.
    // Stop both the post-send refresh and its follow-up model lookup.
    const leave = () => {
      setLeaving(true)
      clearTimeout(scheduled)
      scheduled = undefined
      active?.abort()
      active = undefined
    }
    const wake = () => { if (!document.hidden && !leaving()) reload() }
    const restore = () => {
      if (!leaving()) return
      setLeaving(false)
      wake()
    }
    const poll = setInterval(() => { if (!document.hidden && !leaving()) { void refresh(); void inbox.refresh() } }, 60_000)
    const events = new EventSource(apiUrl('/api/events'))
    events.addEventListener('inbox_updated', () => void inbox.refresh())
    events.addEventListener('sessions_changed', schedule)
    window.addEventListener('beforeunload', leave)
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', restore)
    window.addEventListener('focus', restore) // navigation cancelled
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    onCleanup(() => {
      window.removeEventListener('beforeunload', leave)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('focus', restore)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
      clearInterval(poll)
      clearTimeout(scheduled)
      events.close()
      active?.abort()
      active = undefined
      pinsVersion++
    })
  })
  return { sessions, icons, modelFor, pinned, get, inbox, error, pinsError, pending, clock,
    refresh, schedule, updatePins, include, reload }
}
export type Directory = ReturnType<typeof createDirectory>
