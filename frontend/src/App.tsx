import { Show, Suspense, createEffect, createMemo, createSignal, lazy, onCleanup, onMount } from 'solid-js'
import {
  clearInboxForChat, createChat, deleteChat, fetchAgents, fetchInbox, fetchPins, fetchQuickLinks, fetchSessions,
  interruptChat, renameChat, resumeChat, saveQuickLinks, setAutopilot, setPin, unarchiveChat,
  type AgentInfo, type PinMeta, type QuickLink, type SessionItem,
} from './api'
import { apiUrl } from './lib/path'
import { checkStaleBuildVersion, hashForRoute, routeFromHash, updateFavicon } from './lib/shellHelpers'
import { SIDEBAR_COLLAPSED_KEY, readBoolPref, writeBoolPref } from './lib/sidebarPrefs'
import { pageTitle } from './lib/pageTitle'
import { createChatSession } from './lib/useChatSession'
import { attachBrowserNetworkListeners, createNetworkMonitor, type NetworkPhase } from './lib/networkStatus'
import { createTypeAhead, isEditableFocused } from './lib/typeAhead'
import { Sidebar, type RouteView } from './components/Sidebar'
import { ChatHeader, ChatStatusBanners } from './components/ChatHeader'
import { ConnectionBar } from './components/ConnectionBar'
import { MessageView } from './components/MessageView'
import { Composer } from './components/Composer'
import { FrontPageTab } from './components/FrontPageTab'
import { InboxView } from './components/InboxView'
import { BriefView } from './components/BriefView'
import { SidecarTab } from './components/SidecarTab'
import { WikiView } from './components/WikiView'
import { DiffTab, FilePreviewDrawer, FilesView } from './components/FilesView'
import { SchedulerView } from './components/SchedulerView'
import { CostsView } from './components/CostsView'
import { Modal, type ModalSpec } from './components/Modal'
import { BugFiledToast, BugReportModal, createBugReporter } from './components/BugReportModal'

declare const __BUILD_VERSION__: string | undefined
declare const __BUILD_TIME__: string | undefined

const Terminal = lazy(() => import('./components/Terminal').then(m => ({ default: m.Terminal })))

export default function App() {
  const [route, setRouteSignal] = createSignal<RouteView>(routeFromHash(window.location.hash))
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [sidebarCollapsed, setSidebarCollapsed] = createSignal(readBoolPref(SIDEBAR_COLLAPSED_KEY, false))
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
  const [creating, setCreating] = createSignal(false)
  const [preview, setPreview] = createSignal<{ path: string; line?: number } | null>(null)
  const [modalSpec, setModalSpec] = createSignal<ModalSpec | null>(null)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [promptsOnly, setPromptsOnly] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const [netPhase, setNetPhase] = createSignal<NetworkPhase>(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online')

  let dragDepth = 0
  let searchAbort: AbortController | null = null
  let globalEvents: EventSource | null = null
  const typeAhead = createTypeAhead()
  let composerApi: { focus: () => void; typeChar: (ch: string) => void; addFiles: (files: FileList | File[]) => void; isExpanded: () => boolean; collapse: () => void } | null = null

  const currentChatId = createMemo(() => route().kind === 'chat' ? (route() as Extract<RouteView, { kind: 'chat' }>).id : null)
  const currentTab = () => route().kind === 'chat' ? ((route() as Extract<RouteView, { kind: 'chat' }>).tab || 'chat') : 'chat'
  const currentSession = () => sessions().find(s => s.id === currentChatId()) || null

  function navigate(next: RouteView) {
    const sameChat = next.kind === 'chat' && route().kind === 'chat' && next.id === currentChatId()
    setRouteSignal(next)
    if (sameChat && (chat.loadError() || chat.showingCached())) chat.retry()
    const desired = hashForRoute(next)
    if (window.location.hash !== desired) window.location.hash = desired || '#'
  }

  const askConfirm = (title: string, message?: string) => new Promise<boolean>(resolve => setModalSpec({ kind: 'confirm', title, message, resolve }))
  const askPrompt = (title: string, placeholder = '', initialValue = '') => new Promise<string | null>(resolve => setModalSpec({ kind: 'prompt', title, placeholder, initialValue, resolve }))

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
    if (globalEvents) { try { globalEvents.close() } catch {} globalEvents = null }
    const es = new EventSource(apiUrl('/api/events'))
    es.addEventListener('inbox_updated', () => { setInboxTick(t => t + 1); void fetchInbox().then(r => setInboxUnread(inboxBadgeCount(r))).catch(() => {}) })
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
    onResetMenu: () => setMenuOpen(false),
    onStreamStatus: st => st === 'connected' ? net.reportStreamConnected() : net.reportStreamDisconnected(),
  })

  const checkBuildVersion = () => checkStaleBuildVersion(typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : '')
  const bugReporter = createBugReporter({
    getRouteKind: () => route().kind,
    getSessionId: currentChatId,
    getSessionTitle: () => currentSession()?.title || null,
    buildVersion: typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : '',
    onFiled: () => { void refreshSessions(); setInboxTick(t => t + 1) },
  })

  createEffect(() => {
    document.title = route().kind === 'inbox' ? 'Feather Inbox' : pageTitle(currentSession()?.title)
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (meta) meta.content = route().kind === 'inbox' ? '#fafbfc' : '#0b0f14'
  })
  createEffect(() => { const cid = currentChatId(); setPromptsOnly(false); if (cid) void clearInboxForChat(cid).catch(() => {}) })

  // Dynamic active/idle favicon
  createEffect(() => {
    const s = currentSession()
    if (!s) updateFavicon('#3b4252')
    else if (chat.working() || s.isActive) updateFavicon('#4aba6a')
    else updateFavicon('#6e7681')
  })

  onMount(async () => {
    const onHash = () => {
      const parsed = routeFromHash(window.location.hash), cur = route()
      if (parsed.kind === 'chat' && cur.kind === 'chat' && parsed.id === cur.id) return
      setRouteSignal(parsed)
    }
    window.addEventListener('hashchange', onHash)
    const [ag, pl, ql, ib] = await Promise.all([
      fetchAgents().catch(() => ({ agents: [], defaultAgent: 'agy' })), fetchPins().catch(() => ({})),
      fetchQuickLinks().catch(() => []), fetchInbox().catch(() => ({ cards: [], unread: 0, actionCount: 0 })),
    ])
    setAgents(ag.agents); setPins(pl); setQuickLinks(ql); setInboxUnread(inboxBadgeCount(ib))
    await refreshSessions('')

    // Idle-prefetch Terminal WASM bundle
    const ric = (window as any).requestIdleCallback
    if (ric) ric(() => void import('./components/Terminal').catch(() => {}))

    const onVis = () => { if (!document.hidden && navigator.onLine !== false) { void refreshSessions(); void checkBuildVersion() } }
    const detachNet = attachBrowserNetworkListeners(net)
    const onGlobalKey = (e: KeyboardEvent) => {
      if (modalSpec() || preview() || bugReporter.draft()) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        if (route().kind !== 'shell' && !(route().kind === 'chat' && currentTab() === 'terminal')) {
          e.preventDefault()
          toggleSidebar()
          return
        }
      }
      if (e.key === 'Escape') {
        if (composerApi?.isExpanded()) { composerApi.collapse(); return }
        const cid = currentChatId()
        if (cid && chat.working()) {
          e.preventDefault()
          chat.clearWorking()
          void interruptChat(cid).catch(err => console.warn('[interrupt]', err))
        }
        return
      }
      // A new chat is starting: keep the keys and give them to its draft (see handleNewChat).
      if (creating()) { if (typeAhead.capture(e, isEditableFocused())) e.preventDefault(); return }
      if (route().kind !== 'chat' || currentTab() !== 'chat') return
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || isEditableFocused()) return
      e.preventDefault()
      composerApi?.typeChar(e.key)
    }

    let touchStart: { x: number; y: number } | null = null
    const onTouchStart = (e: TouchEvent) => { touchStart = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null }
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

    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('keydown', onGlobalKey)
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })

    const pollSessions = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void refreshSessions() }, 15_000)
    const pollHealth = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void checkBuildVersion() }, 60_000)

    openGlobalEvents()

    onCleanup(() => {
      detachNet()
      window.removeEventListener('hashchange', onHash); document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('keydown', onGlobalKey)
      window.removeEventListener('touchstart', onTouchStart); window.removeEventListener('touchend', onTouchEnd)
      clearInterval(pollSessions); clearInterval(pollHealth)
      if (globalEvents) { try { globalEvents.close() } catch {} globalEvents = null }
    })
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

  async function handleNewChat(agent?: string) {
    typeAhead.reset()
    setCreating(true)
    try {
      const created = await createChat({ agent, requestId: crypto.randomUUID() })
      typeAhead.flushTo(created.id)
      navigate({ kind: 'chat', id: created.id, tab: 'chat' })
      requestAnimationFrame(() => composerApi?.focus())
    } finally { setCreating(false); typeAhead.reset() }
    void refreshSessions()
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

  function toggleSidebar() {
    if (window.innerWidth <= 820) {
      setSidebarOpen(o => { if (!o) void refreshSessions(); return !o })
    } else {
      setSidebarCollapsed(c => (writeBoolPref(SIDEBAR_COLLAPSED_KEY, !c), !c))
    }
  }

  function setChatTab(tab: 'chat' | 'page' | 'sidecar' | 'diff' | 'terminal') {
    const id = currentChatId()
    if (id) setRouteSignal({ kind: 'chat', id, tab })
  }

  const buildStamp = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : ''

  return (
    <div class="app-shell">
      <Sidebar
        open={sidebarOpen()} desktopCollapsed={sidebarCollapsed()} onClose={() => setSidebarOpen(false)} onCollapse={toggleSidebar}
        route={route()}
        onNavigate={navigate}
        agents={agents()}
        sessions={sessions()}
        pins={pins()}
        quickLinks={quickLinks()}
        inboxUnread={inboxUnread()}
        searchQuery={searchQuery()}
        searching={searching()}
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

        <ChatHeader
          route={route()}
          currentChatId={currentChatId()}
          currentSession={currentSession()}
          pins={pins()}
          menuOpen={menuOpen()}
          sidebarCollapsed={sidebarCollapsed()}
          promptsOnly={promptsOnly()}
          buildStamp={buildStamp}
          capturingBug={bugReporter.capturing()}
          onCaptureBug={() => void bugReporter.capture()}
          onOpenMenu={toggleSidebar}
          onToggleOverflow={() => setMenuOpen(!menuOpen())}
          onCloseOverflow={() => setMenuOpen(false)}
          onTogglePromptsOnly={() => setPromptsOnly(v => !v)}
          onToggleAutopilot={async () => {
            const id = currentChatId()!
            await setAutopilot(id, !currentSession()?.autopilot?.enabled)
            await refreshSessions()
          }}
          onTogglePin={async () => {
            const id = currentChatId()!
            setPins(await setPin(id, !pins()[id]?.pinned, !!currentSession()?.hasFrontPage))
          }}
          onRename={async () => {
            const id = currentChatId()!
            const next = await askPrompt('Rename chat', 'Short title', currentSession()?.title || '')
            if (next?.trim()) { await renameChat(id, next.trim()); await refreshSessions() }
          }}
          onInterrupt={async () => { chat.clearWorking(); await interruptChat(currentChatId()!) }}
          onResume={async () => { await resumeChat(currentChatId()!); await refreshSessions() }}
          onArchive={async () => {
            const id = currentChatId()!
            if (!(await askConfirm('Archive this chat?', 'Stops its tmux pane (if created by v3) and hides it from the list. Transcript stays on disk.'))) return
            await deleteChat(id)
            await refreshSessions()
            navigate({ kind: 'inbox' })
          }}
        />

        <ConnectionBar
          phase={netPhase()}
          daylight={route().kind === 'inbox'}
          onRetry={() => net.retryNow()}
        />

        <ChatStatusBanners
          visible={route().kind === 'chat' && netPhase() !== 'offline' && netPhase() !== 'reconnecting'}
          loadError={chat.loadError()}
          showingCached={chat.showingCached()}
          onRetry={chat.retry}
        />

        <Show when={route().kind === 'chat'}>
          <div class="pill-tabs">
            <button class={`pill ${currentTab() === 'chat' ? 'active' : ''}`} onClick={() => setChatTab('chat')}>Chat</button>
            <button class={`pill ${currentTab() === 'page' ? 'active' : ''}`} onClick={() => setChatTab('page')}>
              {currentSession()?.hasFrontPage ? 'Page' : 'Links'}
            </button>
            <button class={`pill ${currentTab() === 'sidecar' ? 'active' : ''}`} onClick={() => setChatTab('sidecar')}>
              Sidecar
              <Show when={(currentSession()?.sidecars || []).reduce((n, g) => n + (g.peers?.length || 0), 0) > 0}>
                <span class="pill-count">{(currentSession()?.sidecars || []).reduce((n, g) => n + (g.peers?.length || 0), 0)}</span>
              </Show>
            </button>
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
        <Show when={route().kind === 'brief'}>
          <BriefView refreshTick={briefTick()} onOpenChat={id => navigate({ kind: 'chat', id, tab: 'chat' })} confirm={askConfirm} />
        </Show>
        <Show when={route().kind === 'wiki'}><WikiView confirm={askConfirm} /></Show>
        <Show when={route().kind === 'files'}>
          <FilesView
            initialDir={(route() as Extract<RouteView, { kind: 'files' }>).dir}
            messages={chat.messages()}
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

        <Show when={route().kind === 'chat' ? currentChatId() : null} keyed>{(id) => (
          <>
            <Show when={currentTab() === 'chat'}>
              <MessageView
                sessionId={id}
                cwd={currentSession()?.cwd}
                messages={chat.messages()}
                hasMore={chat.hasMore()}
                loading={chat.loading()}
                loadingMore={chat.loadingMore()}
                onLoadMore={chat.handleLoadMore}
                onOpenFile={(p, line) => setPreview({ path: p, line })}
                liveStreamText={chat.liveStream()}
                working={chat.working()}
                activeToolIntent={chat.activeIntent()}
                promptsOnly={promptsOnly()}
                onExitPromptsOnly={() => setPromptsOnly(false)}
              />
              <Composer sessionId={id} onSend={chat.handleSend} onMountRef={api => { composerApi = api }} />
            </Show>
            <Show when={currentTab() === 'page'}>
              <FrontPageTab sessionId={id} refreshTick={frontTick()} onOpenFile={p => setPreview({ path: p })} confirm={askConfirm} />
            </Show>
            <Show when={currentTab() === 'sidecar'}>
              <SidecarTab
                sessionId={id}
                cwd={currentSession()?.cwd || ''}
                agents={agents()}
                nestedSidecars={currentSession()?.sidecars || []}
                onOpenChat={cid => navigate({ kind: 'chat', id: cid, tab: 'chat' })}
                confirm={askConfirm}
              />
            </Show>
            <Show when={currentTab() === 'diff'}>
              <DiffTab sessionId={id} />
            </Show>
            <Show when={currentTab() === 'terminal'}>
              <Suspense fallback={<div style={{ padding: '24px', color: 'var(--text-muted)' }}>Loading terminal…</div>}>
                <Show when={currentSession()?.hasTmux || currentSession()?.isActive} fallback={
                  <div class="scroll-body"><div class="page-wrap"><div class="card">
                    <div>Session tmux pane is dormant.</div>
                    <div><button class="btn btn-primary" onClick={async () => { await resumeChat(id); await refreshSessions() }}>Resume session</button></div>
                  </div></div></div>
                }>
                  <Terminal sessionId={id} onDisconnected={() => void refreshSessions()} />
                </Show>
              </Suspense>
            </Show>
          </>
        )}</Show>
      </main>

      <Show when={preview()} keyed>{(pr) => (
        <FilePreviewDrawer path={pr.path} line={pr.line} onClose={() => setPreview(null)} onOpenFile={(p, line) => setPreview({ path: p, line })} />
      )}</Show>
      <Modal spec={modalSpec()} onClose={() => setModalSpec(null)} />
      <BugReportModal draft={bugReporter.draft()} agents={agents()} onClose={bugReporter.close} onFiled={bugReporter.handleFiled} />
      <BugFiledToast notice={bugReporter.notice()} onOpenChat={id => navigate({ kind: 'chat', id, tab: 'chat' })} onOpenInbox={() => navigate({ kind: 'inbox' })} onDismiss={bugReporter.dismissNotice} />
    </div>
  )
}
