import { Show, Suspense, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { createQuickSend } from './quick/send'
import { QuickLayer } from './quick/QuickSend'
import { createAgentList } from './lib/useAgents'
import {
  clearInboxForChat, deleteChat, fetchInbox, fetchPins, fetchQuickLinks,
  interruptChat, renameChat, resumeChat, saveQuickLinks, setAutopilot, setPin, unarchiveChat,
  type PinMeta, type QuickLink,
} from './api'
import { apiUrl } from './lib/path'
import { checkStaleBuildVersion, hashForRoute, routeFromHash } from './lib/shellHelpers'
import { setTabIcon } from './lib/featherMark'
import { SIDEBAR_COLLAPSED_KEY, readBoolPref, writeBoolPref } from './lib/sidebarPrefs'
import { createDesktopDirectory } from './lib/desktopDirectory'
import { createChatModels } from './lib/chatModels'
import { pageTitle } from './lib/pageTitle'
import { createChatSession } from './lib/useChatSession'
import { createChatLauncher } from './lib/chatWindow'
import type { ComposerApi } from './components/Composer'
import { bindDesktopInput } from './lib/desktopInput'
import { attachBrowserNetworkListeners, createNetworkMonitor, type NetworkPhase } from './lib/networkStatus'
import { Sidebar, type RouteView } from './components/Sidebar'
import { ChatHeader, ChatStatusBanners } from './components/ChatHeader'
import { ConnectionBar } from './components/ConnectionBar'
import { InboxView } from './components/InboxView'
import { BriefView } from './components/BriefView'
import { WikiView } from './components/WikiView'
import { DesktopSession, Terminal } from './components/DesktopSession'
import { FilePreviewDrawer, FilesView } from './components/FilesView'
import { SchedulerView } from './components/SchedulerView'
import { CostsView } from './components/CostsView'
import { FontDialog } from './components/FontPicker'
import { Modal, type ModalSpec } from './components/Modal'
import { BugFiledToast, BugReportModal, createBugReporter } from './components/BugReportModal'

declare const __BUILD_VERSION__: string | undefined
declare const __BUILD_TIME__: string | undefined

export default function App() {
  const [route, setRouteSignal] = createSignal<RouteView>(routeFromHash(window.location.hash))
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [sidebarCollapsed, setSidebarCollapsed] = createSignal(readBoolPref(SIDEBAR_COLLAPSED_KEY, false))
  const { agents, refreshAgents } = createAgentList()
  const [pins, setPins] = createSignal<Record<string, PinMeta>>({})
  const [quickLinks, setQuickLinks] = createSignal<QuickLink[]>([])
  const [inboxUnread, setInboxUnread] = createSignal(0)
  const [inboxTick, setInboxTick] = createSignal(0)
  const [briefTick, setBriefTick] = createSignal(0)
  const [frontTick, setFrontTick] = createSignal(0)
  const [preview, setPreview] = createSignal<{ path: string; line?: number } | null>(null)
  const [modalSpec, setModalSpec] = createSignal<ModalSpec | null>(null)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [fontsOpen, setFontsOpen] = createSignal(false)
  const [promptsOnly, setPromptsOnly] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const [netPhase, setNetPhase] = createSignal<NetworkPhase>(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online')

  let dragDepth = 0
  const launcher = createChatLauncher(id => {
    navigate({ kind: 'chat', id, tab: 'chat' })
    requestAnimationFrame(() => composerApi?.focus())
    void refreshSessions()
  })
  let globalEvents: EventSource | null = null
  let composerApi: ComposerApi | null = null

  const currentChatId = createMemo(() => route().kind === 'chat' ? (route() as Extract<RouteView, { kind: 'chat' }>).id : null)
  const currentTab = () => route().kind === 'chat' ? ((route() as Extract<RouteView, { kind: 'chat' }>).tab || 'chat') : 'chat'
  const { sessions, currentSession, refreshSessions, searchQuery, searching, onSearch, showArchived, setShowArchived, include } =
    createDesktopDirectory(currentChatId)
  const modelFor = createChatModels(sessions,currentChatId,currentTab)

  function navigate(next: RouteView) {
    if (next.kind === 'chat' && next.id === currentChatId() && (!next.tab || next.tab === 'chat')) chat.reload()
    setRouteSignal(next)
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
  const quick = createQuickSend(s => {
    setSidebarOpen(false)
    setMenuOpen(false)
    include(s)
    navigate({ kind:'chat', id:s.id, tab:'chat' })
  }, () => void refreshSessions())
  quick.connect(currentChatId,chat.handleSend,chat.reload)

  createEffect(() => { if (currentTab() === 'sidecar') void refreshAgents() })


  createEffect(() => {
    document.title = route().kind === 'inbox' ? 'Feather Inbox' : pageTitle(currentSession()?.title)
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (meta) meta.content = route().kind === 'inbox' ? '#fafbfc' : '#0b0f14'
  })
  createEffect(() => { const cid = currentChatId(); setPromptsOnly(false); if (cid) void clearInboxForChat(cid).catch(() => {}) })

  createEffect(() => setTabIcon(!!currentSession() && (chat.working() || !!currentSession()!.isActive)))

  onMount(() => {
    const onHash = () => {
      const parsed = routeFromHash(window.location.hash), cur = route()
      if (parsed.kind === 'chat' && cur.kind === 'chat' && parsed.id === cur.id) return
      setRouteSignal(parsed)
    }
    window.addEventListener('hashchange', onHash)
    void Promise.all([
      fetchPins().catch(() => ({})),
      fetchQuickLinks().catch(() => []),
      fetchInbox().catch(() => ({ cards: [], unread: 0, actionCount: 0 })),
    ]).then(([pl,ql,ib]) => {
      setPins(pl)
      setQuickLinks(ql)
      setInboxUnread(inboxBadgeCount(ib))
    })
    void refreshSessions('')

    // Idle-prefetch Terminal WASM bundle
    const ric = (window as any).requestIdleCallback
    if (ric) ric(() => void import('./components/Terminal').catch(() => {}))

    const onVis = () => { if (!document.hidden && navigator.onLine !== false) { void refreshSessions(); void checkBuildVersion() } }
    const detachNet = attachBrowserNetworkListeners(net)
    const detachInput = bindDesktopInput({
      composer:()=>composerApi, sidebarOpen, setSidebarOpen, toggleSidebar, currentChatId, currentTab, route, launcher, chat,
      blocked:()=>!!(bugReporter.draft() || quick.mode() || modalSpec() || preview() || fontsOpen() || document.querySelector('dialog[open]')),
    })
    document.addEventListener('visibilitychange', onVis)
    const pollSessions = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void refreshSessions() }, 15_000)
    const pollHealth = setInterval(() => { if (!document.hidden && navigator.onLine !== false) void checkBuildVersion() }, 60_000)

    openGlobalEvents()

    onCleanup(() => {
      detachNet()
      window.removeEventListener('hashchange', onHash); document.removeEventListener('visibilitychange', onVis)
      detachInput()
      clearInterval(pollSessions); clearInterval(pollHealth)
      if (globalEvents) { try { globalEvents.close() } catch {} globalEvents = null }
    })
  })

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
        agents={agents}
        onOpenAgentMenu={refreshAgents}
        sessions={sessions()}
        modelFor={modelFor}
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
        onNewChat={launcher.launch}
        startFailed={launcher.failed()}
        creating={launcher.creating()}
        onAddQuickLink={handleAddQuickLink}
        onRemoveQuickLink={handleRemoveQuickLink}
        onFonts={() => setFontsOpen(true)}
      />

      <main
        class="main-pane"
        onDragEnter={e => { if (route().kind !== 'chat') return; e.preventDefault(); dragDepth++; setDragging(true) }}
        onDragOver={e => { if (route().kind === 'chat') e.preventDefault() }}
        onDragLeave={() => { if (route().kind !== 'chat') return; dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) setDragging(false) }}
        onDrop={e => {
          if (route().kind !== 'chat') return
          const handled = e.defaultPrevented
          e.preventDefault(); dragDepth = 0; setDragging(false)
          if (handled) return
          if (e.dataTransfer?.files?.length) { setChatTab('chat'); composerApi?.addFiles(e.dataTransfer.files) }
        }}
      >
        <Show when={dragging()}><div class="drop-overlay">Drop images or files to attach</div></Show>

        <ChatHeader quick={quick}
          model={modelFor(currentChatId())}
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
          loadError={chat.historyStatus() === 'error' ? 'Couldn’t load chat history. Retrying…' : null}
          showingCached={chat.showingCached()}
          onRetry={chat.reload}
        />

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

        <Show when={route().kind === 'chat' && currentChatId()}>{(id) => (
          <DesktopSession sessionId={id()} chat={chat} session={currentSession()} tab={currentTab()} setChatTab={setChatTab}
            navigate={navigate} frontTick={frontTick()} agents={agents} refreshSessions={refreshSessions} askConfirm={askConfirm}
            active={!preview() && !fontsOpen() && !quick.mode() && !modalSpec() && !bugReporter.draft() && !menuOpen()} setPreview={setPreview}
            promptsOnly={promptsOnly()} onExitPromptsOnly={() => setPromptsOnly(false)} onComposer={api => { composerApi = api }}/>
        )}</Show>
      </main>

      <Show when={preview()} keyed>{(pr) => (
        <FilePreviewDrawer sessionId={currentTab()==='chat' ? currentChatId() || undefined : undefined} path={pr.path} line={pr.line} onClose={() => setPreview(null)} onOpenFile={(p, line) => setPreview({ path: p, line })} />
      )}</Show>
      <QuickLayer quick={quick} sessions={sessions()}/>
      <FontDialog open={fontsOpen()} onClose={() => setFontsOpen(false)}/>
      <Modal spec={modalSpec()} onClose={() => setModalSpec(null)} />
      <BugReportModal draft={bugReporter.draft()} agents={agents} onClose={bugReporter.close} onFiled={bugReporter.handleFiled} />
      <BugFiledToast notice={bugReporter.notice()} onOpenChat={id => navigate({ kind: 'chat', id, tab: 'chat' })} onOpenInbox={() => navigate({ kind: 'inbox' })} onDismiss={bugReporter.dismissNotice} />
    </div>
  )
}
