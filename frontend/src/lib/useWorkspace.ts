import { createSignal, createMemo, createEffect, onMount, onCleanup, type Accessor } from 'solid-js'
import {
  fetchAgents, fetchInbox, fetchPins, fetchQuickLinks, fetchSessions, fetchSession,
  type AgentInfo, type PinMeta, type QuickLink, type SessionItem,
} from '../api'
import { apiUrl } from './path'
import { createChatSession } from './useChatSession'
import { checkStaleBuildVersion } from './shellHelpers'
import { attachBrowserNetworkListeners, createNetworkMonitor, type NetworkPhase } from './networkStatus'

declare const __BUILD_VERSION__: string | undefined

// Session discovery, active chat and network state share a lifetime. Opening
// the chat picker does not replace the sidebar's search or reconnect streams.
export function createWorkspace(currentChatId: Accessor<string|null>, onResetMenu: () => void) {
  const [agents, setAgents] = createSignal<AgentInfo[]>([])
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  const [pins, setPins] = createSignal<Record<string, PinMeta>>({})
  const [quickLinks, setQuickLinks] = createSignal<QuickLink[]>([])
  const [inboxUnread, setInboxUnread] = createSignal(0)
  const [inboxTick, setInboxTick] = createSignal(0)
  const [briefTick, setBriefTick] = createSignal(0)
  const [frontTick, setFrontTick] = createSignal(0)
  const [searchQuery, setSearchQuery] = createSignal('')
  const [searching, setSearching] = createSignal(false)
  const [showArchived, setShowArchived] = createSignal(false)
  const [netPhase, setNetPhase] = createSignal<NetworkPhase>(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online')

  // Ask can land outside the sidebar's 300 rows or its current search.
  // Refresh missing metadata by the selected ID without replacing that list.
  const [outside, setOutside] = createSignal<SessionItem | null>(null)
  const listed = createMemo(() => sessions().find(s => s.id === currentChatId()))
  const currentSession = () => listed() || (outside()?.id === currentChatId() ? outside() : null)
  const [loaded, setLoaded] = createSignal(false)
  createEffect(() => {
    const id = currentChatId()
    if (!loaded() || !id || listed()) { setOutside(null); return }
    sessions()
    const ac = new AbortController()
    void fetchSession(id, ac.signal).then(result => {
      if (!ac.signal.aborted) setOutside(result.sessions.find(s => s.id === id) || null)
    }).catch(() => {
      if (ac.signal.aborted) return
      setOutside(null)
      console.warn('[workspace] could not refresh current chat details')
    })
    onCleanup(() => ac.abort())
  })

  let searchAbort: AbortController | null = null
  let globalEvents: EventSource | null = null
  const checkBuildVersion = () => checkStaleBuildVersion(typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : '')

  function inboxBadgeCount(r: { counts?: { action?: number; updates?: number }; actionCount?: number; unread?: number }): number {
    if (r.counts && (r.counts.action !== undefined || r.counts.updates !== undefined)) {
      return (r.counts.action || 0) + (r.counts.updates || 0)
    }
    return r.actionCount ?? r.unread ?? 0
  }

  async function refreshSessions(q = searchQuery(), includeArch = showArchived()) {
    searchAbort?.abort()
    const ac = new AbortController()
    searchAbort = ac
    try {
      const res = await fetchSessions(q, 300, { includeArchived: includeArch, signal: ac.signal })
      if (!ac.signal.aborted) {
        setSessions(res.sessions)
        setLoaded(true)
        setSearching(false)
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.warn('[sessions] refresh failed:', err)
        setSearching(false)
      }
    }
  }

  function openGlobalEvents() {
    globalEvents?.close()
    const es = new EventSource(apiUrl('/api/events'))
    es.addEventListener('inbox_updated', () => { setInboxTick(t => t + 1); void fetchInbox().then(r => setInboxUnread(inboxBadgeCount(r))).catch(() => console.warn('[workspace] could not refresh inbox')) })
    es.addEventListener('brief_updated', () => setBriefTick(t => t + 1))
    es.addEventListener('sessions_changed', () => void refreshSessions())
    es.onerror = () => {
      if (es === globalEvents && typeof navigator !== 'undefined' && navigator.onLine === false) net.handleOffline()
    }
    globalEvents = es
  }

  const net = createNetworkMonitor({
    probe: async (signal) => {
      try {
        const res = await fetch(apiUrl('/api/health'), { cache: 'no-store', signal })
        return res.ok
      } catch { return false }
    },
    onPhaseChange: (next) => {
      setNetPhase(next)
      if (next === 'offline') chat.pauseStream()
    },
    onReconnectNeeded: () => {
      openGlobalEvents()
      chat.reconnectNow()
    },
    onRecovered: () => {
      void refreshSessions()
      void checkBuildVersion()
      setInboxTick(t => t + 1)
    },
  })

  const chat = createChatSession({
    currentChatId,
    onFrontUpdated: () => setFrontTick(t => t + 1),
    onSessionsChanged: () => void refreshSessions(),
    onResetMenu,
    onStreamStatus: st => st === 'connected' ? net.reportStreamConnected() : net.reportStreamDisconnected(),
  })

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  function onSearch(q: string) {
    setSearchQuery(q)
    clearTimeout(searchTimer)
    if (q.trim()) {
      setSearching(true)
      searchTimer = setTimeout(() => void refreshSessions(q), 150)
    } else {
      setSearching(false)
      void refreshSessions('')
    }
  }

  onMount(() => {
    const failed = (part:string) => console.warn('[workspace] could not load ' + part)
    void fetchAgents().then(v => setAgents(v.agents)).catch(() => failed('agents'))
    void fetchPins().then(setPins).catch(() => failed('pins'))
    void fetchQuickLinks().then(setQuickLinks).catch(() => failed('links'))
    void fetchInbox().then(r => setInboxUnread(inboxBadgeCount(r))).catch(() => failed('inbox'))
    void refreshSessions('')
    const onVis = () => { if (!document.hidden && navigator.onLine !== false) { void refreshSessions(); void checkBuildVersion() } }
    const detachNet = attachBrowserNetworkListeners(net)
    document.addEventListener('visibilitychange', onVis)
    const pollSessions = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void refreshSessions() }, 15_000)
    const pollHealth = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void checkBuildVersion() }, 60_000)

    openGlobalEvents()

    onCleanup(() => {
      detachNet()
      document.removeEventListener('visibilitychange', onVis)
      clearInterval(pollSessions)
      clearInterval(pollHealth)
      clearTimeout(searchTimer)
      searchAbort?.abort()
      globalEvents?.close()
      globalEvents = null
    })
  })

  return {
    agents, sessions, currentSession, pins, setPins, quickLinks, setQuickLinks, inboxUnread, setInboxUnread,
    inboxTick, setInboxTick, briefTick, frontTick, searchQuery, searching, showArchived,
    setShowArchived, netPhase, net, chat, refreshSessions, onSearch,
  }
}
