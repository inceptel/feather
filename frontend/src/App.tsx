import { Show, createEffect, createMemo, createSignal, lazy, onCleanup, onMount, Suspense } from 'solid-js'
import {
  createChat, deleteChat, fetchAgents, fetchInbox, fetchMessages, fetchPins, fetchQuickLinks,
  fetchSessions, fetchStarred, interruptChat, renameChat, resumeChat, saveQuickLinks, saveStarred,
  sendMessage, setAutopilot, setPin,
  type AgentInfo, type ChatMessage, type PinMeta, type QuickLink, type SessionItem,
} from './api'
import { apiUrl } from './lib/path'
import { reconcileIncomingMessage } from './lib/delivery'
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

const Terminal = lazy(() => import('./components/Terminal').then(m => ({ default: m.Terminal })))

export default function App() {
  const [route, setRoute] = createSignal<RouteView>({ kind: 'inbox' })
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [agents, setAgents] = createSignal<AgentInfo[]>([])
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  const [pins, setPins] = createSignal<Record<string, PinMeta>>({})
  const [starred, setStarred] = createSignal<Record<string, string[]>>({})
  const [quickLinks, setQuickLinks] = createSignal<QuickLink[]>([])
  const [inboxUnread, setInboxUnread] = createSignal(0)
  const [inboxTick, setInboxTick] = createSignal(0)
  const [frontTick, setFrontTick] = createSignal(0)
  const [searchQuery, setSearchQuery] = createSignal('')
  const [creating, setCreating] = createSignal(false)
  const [previewPath, setPreviewPath] = createSignal<string | null>(null)
  const [modalSpec, setModalSpec] = createSignal<ModalSpec | null>(null)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const [droppedFiles, setDroppedFiles] = createSignal<File[]>([])

  // Open chat state
  const [messages, setMessages] = createSignal<ChatMessage[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [nextBefore, setNextBefore] = createSignal(0)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [liveStream, setLiveStream] = createSignal('')
  const [working, setWorking] = createSignal(false)
  let dragDepth = 0

  const currentChatId = createMemo(() => route().kind === 'chat' ? (route() as Extract<RouteView, { kind: 'chat' }>).id : null)
  const currentTab = () => route().kind === 'chat' ? ((route() as Extract<RouteView, { kind: 'chat' }>).tab || 'chat') : 'chat'
  const currentSession = () => sessions().find(s => s.id === currentChatId()) || null
  const currentStarred = createMemo(() => new Set(starred()[currentChatId() || ''] || []))

  function askConfirm(title: string, message?: string): Promise<boolean> {
    return new Promise(resolve => setModalSpec({ kind: 'confirm', title, message, resolve }))
  }
  function askPrompt(title: string, placeholder = '', initial = ''): Promise<string | null> {
    return new Promise(resolve => setModalSpec({ kind: 'prompt', title, placeholder, initial, resolve }))
  }

  async function refreshSessions(q = searchQuery()) {
    try {
      const res = await fetchSessions(q, 120)
      setSessions(res.sessions)
    } catch {}
  }

  onMount(async () => {
    const [ag, pl, st, ql, ib] = await Promise.all([
      fetchAgents().catch(() => ({ agents: [], defaultAgent: 'claude' })),
      fetchPins().catch(() => ({})),
      fetchStarred().catch(() => ({})),
      fetchQuickLinks().catch(() => []),
      fetchInbox().catch(() => ({ cards: [], unread: 0 })),
    ])
    setAgents(ag.agents)
    setPins(pl)
    setStarred(st)
    setQuickLinks(ql)
    setInboxUnread(ib.unread)
    await refreshSessions('')

    const hash = window.location.hash.replace(/^#/, '')
    if (hash === 'wiki') setRoute({ kind: 'wiki' })
    else if (hash === 'costs') setRoute({ kind: 'costs' })
    else if (hash === 'scheduler') setRoute({ kind: 'scheduler' })
    else if (hash && hash.length >= 8) setRoute({ kind: 'chat', id: hash, tab: 'chat' })

    const es = new EventSource(apiUrl('/api/events'))
    es.addEventListener('inbox_updated', () => { setInboxTick(t => t + 1); void fetchInbox().then(r => setInboxUnread(r.unread)).catch(() => {}) })
    es.addEventListener('sessions_changed', () => void refreshSessions())

    // Keep iOS visualViewport synced when on-screen keyboard opens
    const vv = window.visualViewport
    const syncVv = () => {
      if (vv) document.documentElement.style.setProperty('--app-h', `${vv.height}px`)
    }
    syncVv()
    vv?.addEventListener('resize', syncVv)

    onCleanup(() => {
      es.close()
      vv?.removeEventListener('resize', syncVv)
    })
  })

  // Load messages & subscribe to SSE when active chat changes
  createEffect(() => {
    const id = currentChatId()
    setMenuOpen(false)
    if (!id) { setMessages([]); setLiveStream(''); setWorking(false); return }
    window.location.hash = `#${id}`
    setLiveStream('')
    setWorking(false)
    let cancelled = false
    let es: EventSource | null = null

    void fetchMessages(id, 120, 0).then(res => {
      if (cancelled || currentChatId() !== id) return
      setMessages(res.messages.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m))
      setHasMore(res.hasMore)
      setNextBefore(res.nextBefore)

      es = new EventSource(apiUrl(`/api/sessions/${id}/stream?lastEventId=${res.cursor}`))
      es.addEventListener('message', (ev: MessageEvent) => {
        try {
          const msg: ChatMessage = JSON.parse(ev.data)
          setLiveStream('')
          setMessages(prev => reconcileIncomingMessage(prev, msg))
          if (msg.turnEnd) setWorking(false)
          else if (msg.role === 'assistant' && msg.content?.some(b => b.type === 'tool_use')) setWorking(true)
        } catch {}
      })
      es.addEventListener('turn_end', () => setWorking(false))
      es.addEventListener('agent_event', (ev: MessageEvent) => {
        try {
          const e = JSON.parse(ev.data)
          if (e.type === 'assistant_snapshot' && typeof e.text === 'string') { setLiveStream(e.text); setWorking(true) }
          else if (e.type === 'assistant_end' || e.type === 'agent_end') { setLiveStream(''); setWorking(false) }
        } catch {}
      })
      es.addEventListener('front_updated', () => setFrontTick(t => t + 1))
      es.addEventListener('autopilot', () => void refreshSessions())
    })

    onCleanup(() => { cancelled = true; es?.close() })
  })

  let searchTimer: any
  function onSearch(q: string) {
    setSearchQuery(q)
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void refreshSessions(q), 150)
  }

  async function handleNewChat(agent?: string) {
    setCreating(true)
    try {
      const created = await createChat({ agent })
      await refreshSessions()
      setRoute({ kind: 'chat', id: created.id, tab: 'chat' })
    } finally { setCreating(false) }
  }

  async function handleSend(text: string) {
    const id = currentChatId()
    if (!id) return
    const tempId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setMessages(prev => [...prev, { uuid: tempId, role: 'user', timestamp: new Date().toISOString(), content: [{ type: 'text', text }], delivery: 'sent' }])
    setWorking(true)
    try {
      await sendMessage(id, text, crypto.randomUUID())
    } catch (err) {
      setMessages(prev => prev.filter(m => m.uuid !== tempId))
      setWorking(false)
      throw err
    }
  }

  async function handleToggleStar(uuid: string) {
    const id = currentChatId()
    if (!id) return
    const next = { ...starred() }
    const list = [...(next[id] || [])]
    const idx = list.indexOf(uuid)
    if (idx >= 0) list.splice(idx, 1)
    else list.push(uuid)
    if (list.length) next[id] = list
    else delete next[id]
    setStarred(next)
    await saveStarred(next).catch(() => {})
  }

  async function handleLoadMore() {
    const id = currentChatId()
    if (!id || loadingMore()) return
    setLoadingMore(true)
    try {
      const res = await fetchMessages(id, 100, nextBefore())
      const older = res.messages.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m)
      setMessages(prev => [...older, ...prev])
      setHasMore(res.hasMore)
      setNextBefore(res.nextBefore)
    } finally { setLoadingMore(false) }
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
    if (id) setRoute({ kind: 'chat', id, tab })
  }

  return (
    <div class="app-shell">
      <Sidebar
        open={sidebarOpen()}
        onClose={() => setSidebarOpen(false)}
        route={route()}
        onNavigate={setRoute}
        agents={agents()}
        sessions={sessions()}
        pins={pins()}
        quickLinks={quickLinks()}
        inboxUnread={inboxUnread()}
        searchQuery={searchQuery()}
        onSearch={onSearch}
        onNewChat={handleNewChat}
        creating={creating()}
        onAddQuickLink={handleAddQuickLink}
        onRemoveQuickLink={handleRemoveQuickLink}
      />

      <main
        class="main-pane"
        onDragEnter={e => {
          if (route().kind !== 'chat') return
          e.preventDefault()
          dragDepth++
          setDragging(true)
        }}
        onDragOver={e => { if (route().kind === 'chat') e.preventDefault() }}
        onDragLeave={() => {
          if (route().kind !== 'chat') return
          dragDepth = Math.max(0, dragDepth - 1)
          if (dragDepth === 0) setDragging(false)
        }}
        onDrop={e => {
          if (route().kind !== 'chat') return
          e.preventDefault()
          dragDepth = 0
          setDragging(false)
          if (e.dataTransfer?.files?.length) {
            setChatTab('chat')
            setDroppedFiles(Array.from(e.dataTransfer.files))
          }
        }}
      >
        <Show when={dragging()}>
          <div class="drop-overlay">Drop images or files to attach</div>
        </Show>

        <header class="topbar">
          <button class="btn btn-icon menu-btn" aria-label="Menu" onClick={() => setSidebarOpen(true)}>☰</button>
          <Show when={route().kind === 'chat'} fallback={
            <div class="topbar-title"><strong>Feather v3</strong><span>{route().kind}</span></div>
          }>
            <div class="topbar-title">
              <strong>{currentSession()?.title || currentChatId()?.slice(0, 8)}</strong>
              <span>{currentSession()?.agent || 'chat'} · {currentSession()?.cwd || ''}</span>
            </div>
            <button class={`btn ${currentSession()?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={async () => {
              const id = currentChatId()!
              const on = !!currentSession()?.autopilot?.enabled
              await setAutopilot(id, !on)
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
                    const isPinned = !!pins()[id]?.pinned
                    setPins(await setPin(id, !isPinned, !!currentSession()?.hasFrontPage))
                  }}>{pins()[currentChatId() || '']?.pinned ? '★ Unpin chat' : '☆ Pin chat'}</button>
                  <button class="overflow-item" onClick={async () => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    const next = await askPrompt('Rename chat', 'Short title', currentSession()?.title || '')
                    if (next?.trim()) { await renameChat(id, next.trim()); await refreshSessions() }
                  }}>✎ Rename chat</button>
                  <button class="overflow-item" onClick={() => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    window.open(apiUrl(`/api/sessions/${id}/export`), '_blank')
                  }}>⬇ Export Markdown</button>
                  <button class="overflow-item" onClick={async () => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    await resumeChat(id)
                    await refreshSessions()
                  }}>↻ Resume tmux</button>
                  <div class="overflow-sep" />
                  <button class="overflow-item danger" onClick={async () => {
                    setMenuOpen(false)
                    const id = currentChatId()!
                    if (!(await askConfirm('Delete this chat?', 'Removes it from Feather v3 (v2 sessions stay protected on disk).'))) return
                    await deleteChat(id)
                    await refreshSessions()
                    setRoute({ kind: 'inbox' })
                  }}>🗑 Delete chat</button>
                </div>
              </Show>
            </div>
          </Show>
        </header>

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
              <button class="pill" onClick={() => setRoute({ kind: 'files', dir: currentSession()!.cwd })}>Folder</button>
            </Show>
          </div>
        </Show>

        <Show when={route().kind === 'inbox'}>
          <InboxView refreshTick={inboxTick()} onUnreadChange={setInboxUnread} onOpenChat={id => setRoute({ kind: 'chat', id, tab: 'chat' })} />
        </Show>
        <Show when={route().kind === 'wiki'}><WikiView /></Show>
        <Show when={route().kind === 'files'}>
          <FilesView initialDir={(route() as Extract<RouteView, { kind: 'files' }>).dir} onOpenFile={setPreviewPath} />
        </Show>
        <Show when={route().kind === 'scheduler'}><SchedulerView confirm={askConfirm} /></Show>
        <Show when={route().kind === 'costs'}><CostsView onOpenChat={id => setRoute({ kind: 'chat', id, tab: 'chat' })} /></Show>

        <Show when={route().kind === 'chat' && currentChatId()}>{(id) => (
          <>
            <Show when={currentTab() === 'chat'}>
              <MessageView
                sessionId={id()}
                messages={messages()}
                hasMore={hasMore()}
                loadingMore={loadingMore()}
                onLoadMore={handleLoadMore}
                onOpenFile={setPreviewPath}
                liveStreamText={liveStream()}
                working={working()}
                starred={currentStarred()}
                onToggleStar={handleToggleStar}
              />
              <Composer
                sessionId={id()}
                isActive={!!currentSession()?.isActive || working()}
                onSend={handleSend}
                onStop={() => { setWorking(false); void interruptChat(id()) }}
                droppedFiles={droppedFiles()}
                onConsumedDrop={() => setDroppedFiles([])}
              />
            </Show>
            <Show when={currentTab() === 'page'}>
              <FrontPageTab sessionId={id()} refreshTick={frontTick()} onOpenFile={setPreviewPath} confirm={askConfirm} />
            </Show>
            <Show when={currentTab() === 'sidecar'}>
              <SidecarTab sessionId={id()} cwd={currentSession()?.cwd || ''} agents={agents()} onOpenChat={cid => setRoute({ kind: 'chat', id: cid, tab: 'chat' })} confirm={askConfirm} />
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

      <FilePreviewDrawer path={previewPath()} onClose={() => setPreviewPath(null)} />
      <Modal spec={modalSpec()} onClose={() => setModalSpec(null)} />
    </div>
  )
}
