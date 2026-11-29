import { Show, Suspense, createEffect, createMemo, createSignal, lazy, onCleanup, onMount } from 'solid-js'
import {
  createChat, deleteChat, fetchAgents, fetchHealth, fetchInbox, fetchMessages, fetchPins,
  fetchQuickLinks, fetchSessions, interruptChat, renameChat, resumeChat, saveQuickLinks,
  sendMessage, setAutopilot, setPin, unarchiveChat,
  type AgentInfo, type ChatMessage, type PinMeta, type QuickLink, type SessionItem,
} from './api'
import { apiUrl } from './lib/path'
import { reconcileIncomingMessage } from './lib/delivery'
import { subscribeSessionStream, type StreamStatus } from './lib/chatStream'
import { toolIntentTransition } from './lib/toolIntentStatus'
import { Sidebar, type RouteView } from './components/Sidebar'
import { MessageView } from './components/MessageView'
import { Composer } from './components/Composer'
import { FrontPageTab } from './components/FrontPageTab'
import { InboxView } from './components/InboxView'
import { SidecarTab } from './components/SidecarTab'
import { WikiView } from './components/WikiView'
import { DiffTab, FilePreviewDrawer, FilesView } from './components/FilesView'
import { SchedulerView } from './components/SchedulerView'
import { CostsView } from './components/CostsView'
import { Modal, type ModalSpec } from './components/Modal'

declare const __BUILD_VERSION__: string | undefined
declare const __BUILD_TIME__: string | undefined

const Terminal = lazy(() => import('./components/Terminal').then(m => ({ default: m.Terminal })))

function routeFromHash(rawHash: string): RouteView {
  const hash = rawHash.replace(/^#/, '')
  if (hash === 'wiki') return { kind: 'wiki' }
  if (hash === 'costs') return { kind: 'costs' }
  if (hash === 'scheduler' || hash === 'autopilot') return { kind: 'scheduler' }
  if (hash === 'files') return { kind: 'files' }
  if (hash === 'shell' || hash === 'terminal') return { kind: 'shell' }
  if (hash && hash.length >= 8) return { kind: 'chat', id: hash, tab: 'chat' }
  return { kind: 'inbox' }
}

function hashForRoute(r: RouteView): string {
  if (r.kind === 'chat') return `#${r.id}`
  if (r.kind === 'inbox') return ''
  return `#${r.kind}`
}

function updateFavicon(color: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link) }
  link.href = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="13" fill="${encodeURIComponent(color)}"/></svg>`
}

export default function App() {
  const [route, setRouteSignal] = createSignal<RouteView>({ kind: 'inbox' })
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [agents, setAgents] = createSignal<AgentInfo[]>([])
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  const [pins, setPins] = createSignal<Record<string, PinMeta>>({})
  const [quickLinks, setQuickLinks] = createSignal<QuickLink[]>([])
  const [inboxUnread, setInboxUnread] = createSignal(0)
  const [inboxTick, setInboxTick] = createSignal(0)
  const [frontTick, setFrontTick] = createSignal(0)
  const [searchQuery, setSearchQuery] = createSignal('')
  const [showArchived, setShowArchived] = createSignal(false)
  const [creating, setCreating] = createSignal(false)
  const [preview, setPreview] = createSignal<{ path: string; line?: number } | null>(null)
  const [modalSpec, setModalSpec] = createSignal<ModalSpec | null>(null)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)

  // Open chat state
  const [messages, setMessages] = createSignal<ChatMessage[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [nextBefore, setNextBefore] = createSignal(0)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [liveStream, setLiveStream] = createSignal('')
  const [working, setWorking] = createSignal(false)
  const [activeIntent, setActiveIntent] = createSignal<string | null>(null)
  const [streamStatus, setStreamStatus] = createSignal<StreamStatus>('connected')

  let dragDepth = 0
  let selectionGen = 0
  let liveArrivals = 0
  let searchAbort: AbortController | null = null
  let composerApi: { focus: () => void; typeChar: (ch: string) => void; addFiles: (files: FileList | File[]) => void; isExpanded: () => boolean; collapse: () => void } | null = null

  const currentChatId = createMemo(() => route().kind === 'chat' ? (route() as Extract<RouteView, { kind: 'chat' }>).id : null)
  const currentTab = () => route().kind === 'chat' ? ((route() as Extract<RouteView, { kind: 'chat' }>).tab || 'chat') : 'chat'
  const currentSession = () => sessions().find(s => s.id === currentChatId()) || null

  function navigate(next: RouteView) {
    setRouteSignal(next)
    const desired = hashForRoute(next)
    if (window.location.hash !== desired) window.location.hash = desired || '#'
  }

  function askConfirm(title: string, message?: string): Promise<boolean> {
    return new Promise(resolve => setModalSpec({ kind: 'confirm', title, message, resolve }))
  }
  function askPrompt(title: string, placeholder = '', initialValue = ''): Promise<string | null> {
    return new Promise(resolve => setModalSpec({ kind: 'prompt', title, placeholder, initialValue, resolve }))
  }

  async function refreshSessions(q = searchQuery(), includeArch = showArchived()) {
    searchAbort?.abort()
    const ac = new AbortController()
    searchAbort = ac
    try {
      const res = await fetchSessions(q, 300, { includeArchived: includeArch, signal: ac.signal })
      if (!ac.signal.aborted) setSessions(res.sessions)
    } catch (err: any) {
      if (err?.name !== 'AbortError') console.warn('[sessions] refresh failed:', err)
    }
  }

  async function checkBuildVersion() {
    const buildVer = typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : ''
    if (!buildVer) return
    try {
      const h = await fetchHealth()
      if (h.version && h.version !== buildVer && sessionStorage.getItem('feather3-reloaded-ver') !== h.version) {
        sessionStorage.setItem('feather3-reloaded-ver', h.version)
        window.location.reload()
      }
    } catch (err) { console.warn('[health] version check failed:', err) }
  }

  // Dynamic active/idle favicon
  createEffect(() => {
    const s = currentSession()
    if (!s) updateFavicon('#3b4252')
    else if (working() || s.isActive) updateFavicon('#4aba6a')
    else updateFavicon('#6e7681')
  })

  onMount(async () => {
    const [ag, pl, ql, ib] = await Promise.all([
      fetchAgents().catch(() => ({ agents: [], defaultAgent: 'agy' })),
      fetchPins().catch(() => ({})),
      fetchQuickLinks().catch(() => []),
      fetchInbox().catch(() => ({ cards: [], unread: 0 })),
    ])
    setAgents(ag.agents)
    setPins(pl)
    setQuickLinks(ql)
    setInboxUnread(ib.unread)
    await refreshSessions('')
    setRouteSignal(routeFromHash(window.location.hash))

    // Idle-prefetch Terminal WASM bundle
    const ric = (window as any).requestIdleCallback
    if (ric) ric(() => void import('./components/Terminal').catch(() => {}))

    const onHash = () => setRouteSignal(routeFromHash(window.location.hash))
    const onVis = () => {
      if (!document.hidden) {
        void refreshSessions()
        void checkBuildVersion()
      }
    }
    const onGlobalKey = (e: KeyboardEvent) => {
      if (modalSpec() || preview()) return
      if (e.key === 'Escape') {
        if (composerApi?.isExpanded()) { composerApi.collapse(); return }
        const cid = currentChatId()
        if (cid && working()) {
          e.preventDefault()
          setWorking(false)
          setActiveIntent(null)
          void interruptChat(cid).catch(err => console.warn('[interrupt]', err))
        }
        return
      }
      if (route().kind !== 'chat' || currentTab() !== 'chat') return
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return
      const active = document.activeElement as HTMLElement | null
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable || active.closest('.terminal-host'))) return
      e.preventDefault()
      composerApi?.typeChar(e.key)
    }

    // Mobile edge-swipe to open/close sidebar
    let touchStart: { x: number; y: number } | null = null
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) { touchStart = null; return }
      touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (!touchStart || !e.changedTouches.length) return
      const dx = e.changedTouches[0].clientX - touchStart.x
      const dy = Math.abs(e.changedTouches[0].clientY - touchStart.y)
      if (dy < 50) {
        if (!sidebarOpen() && touchStart.x < 30 && dx > 60) setSidebarOpen(true)
        else if (sidebarOpen() && dx < -60) setSidebarOpen(false)
      }
      touchStart = null
    }

    window.addEventListener('hashchange', onHash)
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('keydown', onGlobalKey)
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })

    const pollSessions = setInterval(() => { if (!document.hidden) void refreshSessions() }, 15_000)
    const pollHealth = setInterval(() => { if (!document.hidden) void checkBuildVersion() }, 60_000)

    const es = new EventSource(apiUrl('/api/events'))
    es.addEventListener('inbox_updated', () => { setInboxTick(t => t + 1); void fetchInbox().then(r => setInboxUnread(r.unread)).catch(() => {}) })
    es.addEventListener('sessions_changed', () => void refreshSessions())

    onCleanup(() => {
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('keydown', onGlobalKey)
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchend', onTouchEnd)
      clearInterval(pollSessions)
      clearInterval(pollHealth)
      es.close()
    })
  })

  // Subscribe to SSE BEFORE loading snapshot so zero live events are ever dropped during load.
  createEffect(() => {
    const id = currentChatId()
    const myGen = ++selectionGen
    liveArrivals = 0
    setMenuOpen(false)
    if (!id) { setMessages([]); setLiveStream(''); setWorking(false); setActiveIntent(null); setStreamStatus('connected'); return }

    setLiveStream('')
    setStreamStatus('connected')
    let snapshotReady = false
    let snapshotCursor = 0
    const buffered: Array<{ kind: 'msg'; msg: ChatMessage; cursor: number } | { kind: 'turn_end'; cursor: number }> = []

    function applyLiveMessage(msg: ChatMessage, cursor: number) {
      if (snapshotReady && cursor > 0 && cursor <= snapshotCursor) return
      setLiveStream('')
      liveArrivals++
      setMessages(prev => reconcileIncomingMessage(prev, msg))
      const next = toolIntentTransition({ status: activeIntent() || '', working: working() }, msg)
      setWorking(next.working)
      setActiveIntent(next.status || null)
    }

    function applyTurnEnd(cursor: number) {
      if (snapshotReady && cursor > 0 && cursor <= snapshotCursor) return
      setWorking(false)
      setActiveIntent(null)
    }

    const sub = subscribeSessionStream(id, null, {
      onMessage(msg, cursor) {
        if (myGen !== selectionGen) return
        if (!snapshotReady) { buffered.push({ kind: 'msg', msg, cursor }); return }
        applyLiveMessage(msg, cursor)
      },
      onTurnEnd(cursor) {
        if (myGen !== selectionGen) return
        if (!snapshotReady) { buffered.push({ kind: 'turn_end', cursor }); return }
        applyTurnEnd(cursor)
      },
      onAgentEvent(ev) {
        if (myGen !== selectionGen) return
        if (ev.type === 'assistant_snapshot' && typeof ev.text === 'string') { setLiveStream(ev.text); setWorking(true) }
        else if (ev.type === 'assistant_end' || ev.type === 'agent_end') { setLiveStream(''); setWorking(false); setActiveIntent(null) }
      },
      onFrontUpdated: () => { if (myGen === selectionGen) setFrontTick(t => t + 1) },
      onAutopilot: () => { if (myGen === selectionGen) void refreshSessions() },
      onStatus: st => { if (myGen === selectionGen) setStreamStatus(st) },
      onReconnected: () => { if (myGen === selectionGen) void refreshSessions() },
    })

    // Load snapshot + auto-anchor past tool-only tails (up to 4 pages / 480 msgs)
    void (async () => {
      try {
        let res = await fetchMessages(id, 120, 0)
        let acc = res.messages
        let before = res.nextBefore
        let more = res.hasMore
        const hasRealUser = (list: ChatMessage[]) => list.some(m => m.role === 'user' && (m.content || []).some(b => b.type === 'text' && b.text?.trim()))
        for (let pages = 0; pages < 3 && more && !hasRealUser(acc); pages++) {
          const older = await fetchMessages(id, 120, before)
          acc = [...older.messages, ...acc]
          before = older.nextBefore
          more = older.hasMore
        }
        if (myGen !== selectionGen) return
        snapshotCursor = res.cursor
        sub.setCursor(res.cursor)
        setMessages(acc.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m))
        setHasMore(more)
        setNextBefore(before)
        setWorking(Boolean(res.working))
        setActiveIntent(res.activeToolIntent || null)
        snapshotReady = true
        for (const ev of buffered) {
          if (ev.kind === 'msg') applyLiveMessage(ev.msg, ev.cursor)
          else applyTurnEnd(ev.cursor)
        }
        buffered.length = 0
      } catch (err) {
        console.warn('[chat] snapshot load failed:', err)
      }
    })()

    onCleanup(() => sub.close())
  })

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  function onSearch(q: string) {
    setSearchQuery(q)
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void refreshSessions(q), 150)
  }

  async function handleNewChat(agent?: string) {
    setCreating(true)
    try {
      const created = await createChat({ agent, requestId: crypto.randomUUID() })
      await refreshSessions()
      navigate({ kind: 'chat', id: created.id, tab: 'chat' })
    } finally { setCreating(false) }
  }

  async function handleSend(targetId: string, text: string, messageId: string) {
    if (!targetId) return
    const tempId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    if (currentChatId() === targetId) {
      setMessages(prev => [...prev, { uuid: tempId, role: 'user', timestamp: new Date().toISOString(), content: [{ type: 'text', text }], delivery: 'sent' }])
      setWorking(true)
    }
    try {
      await sendMessage(targetId, text, messageId)
    } catch (err) {
      if (currentChatId() === targetId) {
        setMessages(prev => prev.filter(m => m.uuid !== tempId))
        setWorking(false)
      }
      throw err
    }
  }

  async function handleLoadMore() {
    const id = currentChatId()
    const myGen = selectionGen
    if (!id || loadingMore()) return
    setLoadingMore(true)
    try {
      const res = await fetchMessages(id, 100, nextBefore() + liveArrivals)
      if (myGen !== selectionGen || currentChatId() !== id) return
      const older = res.messages.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m)
      setMessages(prev => {
        const seen = new Set(prev.map(m => m.uuid))
        return [...older.filter(m => !seen.has(m.uuid)), ...prev]
      })
      setHasMore(res.hasMore)
      setNextBefore(Math.max(0, res.nextBefore - liveArrivals))
    } finally {
      if (myGen === selectionGen) setLoadingMore(false)
    }
  }

  async function handleAddQuickLink() {
    const label = await askPrompt('Link label', 'e.g. Jelly, Grafana, CAD')
    if (!label?.trim()) return
    const url = await askPrompt('Link URL or proxy path', 'e.g. /jelly/ or https://...')
    if (!url?.trim()) return
    const next = [...quickLinks(), { label: label.trim(), url: url.trim() }]
    await saveQuickLinks(next)
    setQuickLinks(next)
  }

  async function handleRemoveQuickLink(idx: number) {
    const item = quickLinks()[idx]
    if (!item || !(await askConfirm(`Remove "${item.label}"?`))) return
    const next = quickLinks().filter((_, i) => i !== idx)
    await saveQuickLinks(next)
    setQuickLinks(next)
  }

  function setChatTab(tab: 'chat' | 'page' | 'sidecar' | 'diff' | 'terminal') {
    const id = currentChatId()
    if (id) setRouteSignal({ kind: 'chat', id, tab })
  }

  const buildStamp = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : ''

  return (
    <div class="app-shell">
      <Sidebar
        open={sidebarOpen()}
        onClose={() => setSidebarOpen(false)}
        route={route()}
        onNavigate={navigate}
        agents={agents()}
        sessions={sessions()}
        pins={pins()}
        quickLinks={quickLinks()}
        inboxUnread={inboxUnread()}
        searchQuery={searchQuery()}
        onSearch={onSearch}
        showArchived={showArchived()}
        onToggleArchived={() => { const next = !showArchived(); setShowArchived(next); void refreshSessions(searchQuery(), next) }}
        onRestoreChat={async (id) => { await unarchiveChat(id); await refreshSessions(searchQuery(), showArchived()) }}
        onRenameChat={async (id, title) => { await renameChat(id, title); await refreshSessions() }}
        onNewChat={handleNewChat}
        creating={creating()}
        onAddQuickLink={handleAddQuickLink}
        onRemoveQuickLink={handleRemoveQuickLink}
      />

      <main
        class="main-pane"
        onDragEnter={e => { if (route().kind !== 'chat') return; e.preventDefault(); dragDepth++; setDragging(true) }}
        onDragOver={e => { if (route().kind === 'chat') e.preventDefault() }}
        onDragLeave={() => { if (route().kind !== 'chat') return; dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) setDragging(false) }}
        onDrop={e => {
          if (route().kind !== 'chat') return
          e.preventDefault(); dragDepth = 0; setDragging(false)
          if (e.dataTransfer?.files?.length) { setChatTab('chat'); composerApi?.addFiles(e.dataTransfer.files) }
        }}
      >
        <Show when={dragging()}><div class="drop-overlay">Drop images or files to attach</div></Show>

        <header class="topbar">
          <button class="btn btn-icon menu-btn" aria-label="Menu" onClick={() => { setSidebarOpen(true); void refreshSessions() }}>☰</button>
          <Show when={route().kind === 'chat'} fallback={
            <div class="topbar-title">
              <strong>Feather v3</strong>
              <span>{route().kind === 'shell' ? 'terminal (bash)' : route().kind}{buildStamp ? ` · ${buildStamp}` : ''}</span>
            </div>
          }>
            <div class="topbar-title">
              <strong>{currentSession()?.title || currentChatId()?.slice(0, 8)}</strong>
              <span>{currentSession()?.agent || 'chat'} · {currentSession()?.cwd || ''}</span>
            </div>
            <button class={`btn ${currentSession()?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={async () => {
              const id = currentChatId()!
              await setAutopilot(id, !currentSession()?.autopilot?.enabled)
              await refreshSessions()
            }}>{currentSession()?.autopilot?.enabled ? 'Stop auto' : 'Keep working'}</button>
            <div class="overflow-wrap">
              <button class="btn btn-icon" aria-label="Chat actions" title="More actions" onClick={() => setMenuOpen(!menuOpen())}>⋯</button>
              <Show when={menuOpen()}>
                <div class="overflow-backdrop" onClick={() => setMenuOpen(false)} />
                <div class="overflow-menu" role="menu">
                  <button class="overflow-item" onClick={async () => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    setPins(await setPin(id, !pins()[id]?.pinned, !!currentSession()?.hasFrontPage))
                  }}>{pins()[currentChatId() || '']?.pinned ? '★ Unpin chat' : '☆ Pin chat'}</button>
                  <button class="overflow-item" onClick={async () => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    const next = await askPrompt('Rename chat', 'Short title', currentSession()?.title || '')
                    if (next?.trim()) { await renameChat(id, next.trim()); await refreshSessions() }
                  }}>✎ Rename chat</button>
                  <button class="overflow-item" onClick={() => {
                    setMenuOpen(false)
                    window.open(apiUrl(`/api/sessions/${currentChatId()}/export`), '_blank')
                  }}>⬇ Export Markdown</button>
                  <button class="overflow-item" onClick={async () => {
                    setMenuOpen(false)
                    setWorking(false); setActiveIntent(null)
                    await interruptChat(currentChatId()!)
                  }}>⏹ Interrupt (Ctrl+C)</button>
                  <button class="overflow-item" onClick={async () => {
                    setMenuOpen(false)
                    await resumeChat(currentChatId()!)
                    await refreshSessions()
                  }}>↻ Resume tmux</button>
                  <div class="overflow-sep" />
                  <button class="overflow-item danger" onClick={async () => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    if (!(await askConfirm('Archive this chat?', 'Stops its tmux pane (if created by v3) and hides it from the list. Transcript stays on disk.'))) return
                    await deleteChat(id)
                    await refreshSessions()
                    navigate({ kind: 'inbox' })
                  }}>🗑 Archive chat</button>
                </div>
              </Show>
            </div>
          </Show>
        </header>

        <Show when={route().kind === 'chat' && streamStatus() === 'reconnecting'}>
          <div class="reconnect-banner">Reconnecting to chat stream…</div>
        </Show>

        <Show when={route().kind === 'chat'}>
          <div class="pill-tabs">
            <button class={`pill ${currentTab() === 'chat' ? 'active' : ''}`} onClick={() => setChatTab('chat')}>Chat</button>
            <button class={`pill ${currentTab() === 'page' ? 'active' : ''}`} onClick={() => setChatTab('page')}>
              {currentSession()?.hasFrontPage ? 'Page' : 'Links'}
            </button>
            <button class={`pill ${currentTab() === 'sidecar' ? 'active' : ''}`} onClick={() => setChatTab('sidecar')}>Sidecar</button>
            <button class={`pill ${currentTab() === 'diff' ? 'active' : ''}`} onClick={() => setChatTab('diff')}>Diff</button>
            <button class={`pill ${currentTab() === 'terminal' ? 'active' : ''}`} onClick={() => setChatTab('terminal')}>Terminal</button>
            <Show when={currentSession()?.cwd}>
              <button class="pill" onClick={() => navigate({ kind: 'files', dir: currentSession()!.cwd })}>Folder</button>
            </Show>
          </div>
        </Show>

        <Show when={route().kind === 'inbox'}>
          <InboxView refreshTick={inboxTick()} onUnreadChange={setInboxUnread} onOpenChat={id => navigate({ kind: 'chat', id, tab: 'chat' })} />
        </Show>
        <Show when={route().kind === 'wiki'}><WikiView /></Show>
        <Show when={route().kind === 'files'}>
          <FilesView
            initialDir={(route() as Extract<RouteView, { kind: 'files' }>).dir}
            messages={messages()}
            onOpenFile={(p) => setPreview({ path: p })}
            confirm={askConfirm}
          />
        </Show>
        <Show when={route().kind === 'scheduler'}>
          <SchedulerView
            sessions={sessions()}
            onOpenChat={id => navigate({ kind: 'chat', id, tab: 'chat' })}
            onSessionsChanged={() => void refreshSessions()}
            confirm={askConfirm}
          />
        </Show>
        <Show when={route().kind === 'costs'}>
          <CostsView onOpenChat={id => navigate({ kind: 'chat', id, tab: 'chat' })} />
        </Show>
        <Show when={route().kind === 'shell'}>
          <Suspense fallback={<div style={{ padding: '24px', color: 'var(--text-muted)' }}>Loading terminal…</div>}>
            <Terminal mode="shell" />
          </Suspense>
        </Show>

        <Show when={route().kind === 'chat' && currentChatId()}>{(id) => (
          <>
            <Show when={currentTab() === 'chat'}>
              <MessageView
                sessionId={id()}
                cwd={currentSession()?.cwd}
                messages={messages()}
                hasMore={hasMore()}
                loadingMore={loadingMore()}
                onLoadMore={handleLoadMore}
                onOpenFile={(p, line) => setPreview({ path: p, line })}
                liveStreamText={liveStream()}
                working={working()}
                activeToolIntent={activeIntent()}
              />
              <Composer
                sessionId={id()}
                onSend={handleSend}
                onMountRef={api => { composerApi = api }}
              />
            </Show>
            <Show when={currentTab() === 'page'}>
              <FrontPageTab sessionId={id()} refreshTick={frontTick()} onOpenFile={p => setPreview({ path: p })} confirm={askConfirm} />
            </Show>
            <Show when={currentTab() === 'sidecar'}>
              <SidecarTab sessionId={id()} cwd={currentSession()?.cwd || ''} agents={agents()} onOpenChat={cid => navigate({ kind: 'chat', id: cid, tab: 'chat' })} confirm={askConfirm} />
            </Show>
            <Show when={currentTab() === 'diff'}>
              <DiffTab sessionId={id()} />
            </Show>
            <Show when={currentTab() === 'terminal'}>
              <Suspense fallback={<div style={{ padding: '24px', color: 'var(--text-muted)' }}>Loading terminal…</div>}>
                <Show when={currentSession()?.hasTmux || currentSession()?.isActive} fallback={
                  <div class="scroll-body"><div class="page-wrap"><div class="card">
                    <div>Session tmux pane is dormant.</div>
                    <div><button class="btn btn-primary" onClick={async () => { await resumeChat(id()); await refreshSessions() }}>Resume session</button></div>
                  </div></div></div>
                }>
                  <Terminal sessionId={id()} onDisconnected={() => void refreshSessions()} />
                </Show>
              </Suspense>
            </Show>
          </>
        )}</Show>
      </main>

      <Show when={preview()}>{(pr) => (
        <FilePreviewDrawer
          path={pr().path}
          line={pr().line}
          onClose={() => setPreview(null)}
          onOpenFile={(p, line) => setPreview({ path: p, line })}
        />
      )}</Show>
      <Modal spec={modalSpec()} onClose={() => setModalSpec(null)} />
    </div>
  )
}
