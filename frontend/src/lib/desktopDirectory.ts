import { createSignal, onCleanup, type Accessor } from 'solid-js'
import { fetchSessions, type SessionItem } from '../api'
import { bookmarked } from './navigation'

export function createDesktopDirectory(currentChatId: Accessor<string | null>) {
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  const [searchQuery, setSearchQuery] = createSignal('')
  const [searching, setSearching] = createSignal(false)
  const [showArchived, setShowArchived] = createSignal(false)
  let searchAbort: AbortController | null = null

  let quickTarget: SessionItem | null = null
  const currentSession = () => sessions().find(s => s.id === currentChatId()) || bookmarked(currentChatId())
    || (quickTarget?.id === currentChatId() ? quickTarget : null)

  async function refreshSessions(q = searchQuery(), includeArch = showArchived()) {
    searchAbort?.abort()
    const ac = new AbortController()
    searchAbort = ac
    try {
      const res = await fetchSessions(q, 300, { includeArchived: includeArch, signal: ac.signal })
      if (!ac.signal.aborted) { setSessions(res.sessions); setSearching(false) }
    } catch (err: any) {
      if (err?.name !== 'AbortError') { console.warn('[sessions] refresh failed:', err); setSearching(false) }
    }
  }

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  function onSearch(q: string) {
    setSearchQuery(q)
    clearTimeout(searchTimer)
    setSearching(!!q.trim())
    if (q.trim()) searchTimer = setTimeout(() => void refreshSessions(q), 150)
    else void refreshSessions('')
  }

  // The destination may be older than the 300 sidebar rows. Keep its
  // title and harness available while its history and the list catch up.
  function include(s: SessionItem) {
    quickTarget = s
    if (searchQuery()) onSearch('')
    setSessions(prev => [s,...prev.filter(item => item.id !== s.id)])
  }
  onCleanup(() => { clearTimeout(searchTimer); searchAbort?.abort() })
  return { sessions, currentSession, refreshSessions, searchQuery, searching, onSearch, showArchived, setShowArchived, include }
}
