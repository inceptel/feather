import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import { apiUrl } from '../lib/path'
import { createChatModels } from '../lib/chatModels'
import { clearInboxForChat, fetchSessions, fetchInbox, fetchPins, setPin, type SessionItem, type InboxCard, type PinMeta } from '../api'
import { createChatIcons } from './chatIconState'
import { readRoute, routeHash, type Route, type ChatPage } from './routes'
import { blankWorkspace, closeChild, compactWorkspace, openChild, parseWorkspace, persistable, visit, type Resource, type Workspace, type Group } from './workspace'

const STORAGE = 'feather.mobile.workspace.1'

export function createDesk(notify: (text: string) => void) {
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
      if (replace) history.replaceState(null, '', hash)
      else history.pushState(null, '', hash)
    }
    setRoute(next)
  }
  const chat = (id: string, page: ChatPage = 'chat', tab?: string) => go({ sid: id, page, child: tab })
  const selectTab = (id: string, tab: string) => chat(id, 'read', tab)
  function show(id: string, r: Resource, parent?: string) {
    const before = untrack(ws)
    const active = visit(before, id, Date.now())
    const { group, tab } = openChild(active.groups[0], r, crypto.randomUUID(), parent)
    batch(() => {
      update(() => ({ ...active, groups: [group, ...active.groups.slice(1)] }))
      selectTab(id, tab.id)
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
  function close(id: string, tabId: string) {
    const current = child()
    if (sid() === id && tabId === current?.id) {
      go({ sid: id, page: current.parent ? 'read' : 'chat', child: current.parent }, true)
    }
    edit(id, g => closeChild(g, tabId))
  }
  function dismiss(id: string) {
    if (sid() === id) go({ home: 'tabs' }, true)
    update(v => ({ ...v, groups: v.groups.filter(g => g.id !== id) }))
  }
  createEffect(() => {
    const id = sid()
    if (id) update(v => visit(v, id, Date.now()))
  })
  createEffect(() => {
    const r = route()
    if (r.sid && r.page === 'read' && child() && group()?.lastTab !== r.child) {
      edit(r.sid, g => ({ ...g, lastTab: r.child }))
    }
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
  return { ws, route, sid, group, child, go, chat, show, close, dismiss, selectTab, markSeen, savePosition }
}
export type Desk = ReturnType<typeof createDesk>

export function createDirectory(desk: Desk) {
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  createEffect(() => {
    const id = desk.sid()
    if (id) void clearInboxForChat(id).catch(e => console.warn('[inbox] clear failed',e))
  })
  const [leaving, setLeaving] = createSignal(false)
  const modelFor = createChatModels(sessions, desk.sid, () => desk.route().page || 'chats', leaving)
  const icons = createChatIcons(sessions)
  const [pins, setPins] = createSignal<Record<string, PinMeta>>({})
  const [inboxTick,setInboxTick] = createSignal(0)
  const [inbox, setInbox] = createSignal<InboxCard[]>([])
  const [unread, setUnread] = createSignal(0)
  const [error, setError] = createSignal('')
  const [inboxError, setInboxError] = createSignal('')
  const [pinsError, setPinsError] = createSignal('')
  const [pending, setPending] = createSignal(true)
  const [clock, setClock] = createSignal(Date.now())
  const byId = createMemo(() => new Map(sessions().map(s => [s.id, s])))
  const get = (id?: string) => id ? byId().get(id) : undefined
  const pinned = (id: string) => !!pins()[id]?.pinned
  const live = createMemo(() => sessions().filter(s => !s.archived && (s.hasTmux || s.isActive)))
  let active: AbortController | undefined
  let inboxVersion = 0, pinsVersion = 0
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
  async function refreshInbox() {
    const version = ++inboxVersion
    try {
      const res = await fetchInbox()
      if (version !== inboxVersion) return
      if (!Array.isArray(res.cards)) throw new Error('Invalid inbox')
      setInbox(res.cards)
      setInboxTick(n => n+1)
      const totalOpen = res.counts && (res.counts.action !== undefined || res.counts.updates !== undefined)
        ? (res.counts.action || 0) + (res.counts.updates || 0)
        : (res.actionCount ?? res.unread ?? 0)
      setUnread(totalOpen)
      setInboxError('')
    } catch (e) {
      if (version === inboxVersion) {
        console.warn('[library] inbox unavailable', e)
        setInboxError('Couldn’t load the inbox.')
      }
    }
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
  function reload() { void refresh(); void refreshInbox(); void updatePins() }
  onMount(() => {
    reload()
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
    const poll = setInterval(() => { if (!document.hidden && !leaving()) { void refresh(); void refreshInbox() } }, 60_000)
    const events = new EventSource(apiUrl('/api/events'))
    events.addEventListener('inbox_updated', () => void refreshInbox())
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
      inboxVersion++
      pinsVersion++
    })
  })
  return { sessions, icons, modelFor, pinned, get, live, inbox, inboxTick, unread, setUnread, error, inboxError, pinsError, pending, clock,
    refresh, refreshInbox, schedule, updatePins, include, reload }
}
export type Directory = ReturnType<typeof createDirectory>
