import { Show, createEffect, createMemo, createSignal, lazy, onCleanup, onMount, Suspense } from 'solid-js'
import {
  createChat, deleteChat, fetchAgents, fetchInbox, fetchMessages, fetchPins, fetchQuickLinks,
  fetchSessions, interruptChat, renameChat, resumeChat, saveQuickLinks, sendMessage, setAutopilot, setPin,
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
  const [quickLinks, setQuickLinks] = createSignal<QuickLink[]>([])
  const [inboxUnread, setInboxUnread] = createSignal(0)
  const [inboxTick, setInboxTick] = createSignal(0)
  const [frontTick, setFrontTick] = createSignal(0)
  const [searchQuery, setSearchQuery] = createSignal('')
  const [creating, setCreating] = createSignal(false)
  const [previewPath, setPreviewPath] = createSignal<string | null>(null)
  const [modalSpec, setModalSpec] = createSignal<ModalSpec | null>(null)

  // Open chat state
  const [messages, setMessages] = createSignal<ChatMessage[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [nextBefore, setNextBefore] = createSignal(0)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [liveStream, setLiveStream] = createSignal('')
  let msgScrollRef: HTMLDivElement | undefined

  const currentChatId = createMemo(() => route().kind === 'chat' ? (route() as Extract<RouteView, { kind: 'chat' }>).id : null)
  const currentTab = () => route().kind === 'chat' ? ((route() as Extract<RouteView, { kind: 'chat' }>).tab || 'chat') : 'chat'
  const currentSession = () => sessions().find(s => s.id === currentChatId()) || null

  function askConfirm(title: string, message?: string, danger = true): Promise<boolean> {
    return new Promise(resolve => setModalSpec({ kind: 'confirm', title, message, danger, confirmLabel: danger ? 'Delete' : 'OK', resolve }))
  }

  function askPrompt(title: string, placeholder?: string, initialValue = ''): Promise<string | null> {
    return new Promise(resolve => setModalSpec({ kind: 'prompt', title, placeholder, initialValue, confirmLabel: 'Save', resolve }))
  }

  async function refreshSessions(q = searchQuery()) {
    try {
      const res = await fetchSessions(q, q ? 200 : 120)
      setSessions(res.sessions)
    } catch {}
  }

  onMount(async () => {
    const [ag, pl, ql, ib] = await Promise.all([
      fetchAgents().catch(() => ({ agents: [], defaultAgent: 'claude' })),
      fetchPins().catch(() => ({})),
      fetchQuickLinks().catch(() => []),
      fetchInbox().catch(() => ({ cards: [], unread: 0 })),
    ])
    setAgents(ag.agents)
    setPins(pl)
    setQuickLinks(ql)
    setInboxUnread(ib.unread)
    await refreshSessions('')

    // Restore hash route (#<sessionId> or #wiki)
    const hash = window.location.hash.replace(/^#/, '')
    if (hash === 'wiki') setRoute({ kind: 'wiki' })
    else if (hash === 'costs') setRoute({ kind: 'costs' })
    else if (hash === 'scheduler') setRoute({ kind: 'scheduler' })
    else if (hash && hash.length >= 8) setRoute({ kind: 'chat', id: hash, tab: 'chat' })

    // Global SSE for inbox + session list refreshes
    const es = new EventSource(apiUrl('/api/events'))
    es.addEventListener('inbox_updated', () => { setInboxTick(t => t + 1); void fetchInbox().then(r => setInboxUnread(r.unread)).catch(() => {}) })
    es.addEventListener('sessions_changed', () => void refreshSessions())
    onCleanup(() => es.close())
  })

  // Load messages & subscribe to SSE when active chat changes
  createEffect(() => {
    const id = currentChatId()
    if (!id) { setMessages([]); setLiveStream(''); return }
    window.location.hash = `#${id}`
    setLiveStream('')
    let cancelled = false
    let es: EventSource | null = null

    void fetchMessages(id, 120, 0).then(res => {
      if (cancelled || currentChatId() !== id) return
      setMessages(res.messages.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m))
      setHasMore(res.hasMore)
      setNextBefore(res.nextBefore)
      queueMicrotask(() => { if (msgScrollRef) msgScrollRef.scrollTop = msgScrollRef.scrollHeight })

      es = new EventSource(apiUrl(`/api/sessions/${id}/stream?lastEventId=${res.cursor}`))
      es.addEventListener('message', (ev: MessageEvent) => {
        try {
          const msg: ChatMessage = JSON.parse(ev.data)
          setLiveStream('')
          setMessages(prev => reconcileIncomingMessage(prev, msg))
          queueMicrotask(() => { if (msgScrollRef) msgScrollRef.scrollTop = msgScrollRef.scrollHeight })
        } catch {}
      })
      es.addEventListener('agent_event', (ev: MessageEvent) => {
        try {
          const e = JSON.parse(ev.data)
          if (e.type === 'assistant_snapshot' && typeof e.text === 'string') setLiveStream(e.text)
          else if (e.type === 'assistant_end' || e.type === 'agent_end') setLiveStream('')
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
    queueMicrotask(() => { if (msgScrollRef) msgScrollRef.scrollTop = msgScrollRef.scrollHeight })
    try {
      await sendMessage(id, text, crypto.randomUUID())
    } catch (err) {
      setMessages(prev => prev.filter(m => m.uuid !== tempId))
      throw err
    }
  }

  async function handleLoadMore() {
    const id = currentChatId()
    if (!id || loadingMore()) return
    setLoadingMore(true)
    try {
      const res = await fetchMessages(id, 100, nextBefore())
      setMessages(prev => [...res.messages, ...prev])
      setHasMore(res.hasMore)
      setNextBefore(res.nextBefore)
    } finally { setLoadingMore(false) }
  }

  async function handleAddQuickLink() {
    const label = await askPrompt('Link label', 'e.g. Jelly, Grafana, CAD')
    if (!label?.trim()) return
    const url = await askPrompt('Link URL or proxy path', 'e.g. /jelly/ or https://…')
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

  function setChatTab(tab: 'chat' | 'page' | 'diff' | 'sidecar' | 'terminal') {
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

      <main class="main-pane">
        <header class="topbar">
          <button class="btn btn-icon menu-btn" aria-label="Menu" onClick={() => setSidebarOpen(true)}>☰</button>
          <Show when={route().kind === 'chat'} fallback={
            <div class="topbar-title"><strong>Feather v3</strong><span>{route().kind}</span></div>
          }>
            <div class="topbar-title">
              <strong>{currentSession()?.title || currentChatId()?.slice(0, 8)}</strong>
              <span>{currentSession()?.agent || 'chat'} · {currentSession()?.cwd || ''}</span>
            </div>
            <button class="btn" title="Toggle pin" onClick={async () => {
              const id = currentChatId()!
              const isPinned = !!pins()[id]?.pinned
              setPins(await setPin(id, !isPinned, !!currentSession()?.hasFrontPage))
            }}>{pins()[currentChatId() || '']?.pinned ? '★' : '☆'}</button>
            <button class={`btn ${currentSession()?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={async () => {
              const id = currentChatId()!
              const on = !!currentSession()?.autopilot?.enabled
              await setAutopilot(id, !on)
              await refreshSessions()
            }}>{currentSession()?.autopilot?.enabled ? 'Stop auto' : 'Keep working'}</button>
            <button class="btn" title="Rename" onClick={async () => {
              const id = currentChatId()!
              const next = await askPrompt('Rename chat', 'Short title', currentSession()?.title || '')
              if (next?.trim()) { await renameChat(id, next.trim()); await refreshSessions() }
            }}>✎</button>
            <button class="btn btn-danger" title="Delete chat" onClick={async () => {
              const id = currentChatId()!
              if (!(await askConfirm('Delete this chat?', 'Stops its tmux pane and removes it from Feather.'))) return
              await deleteChat(id)
              await refreshSessions()
              setRoute({ kind: 'inbox' })
            }}>🗑</button>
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
            <button class={`pill ${currentTab() === 'terminal' ? 'active' : ''}`} onClick={() => {
              if (!currentSession()?.isActive && currentChatId()) void resumeChat(currentChatId()!)
              setChatTab('terminal')
            }}>Terminal</button>
            <Show when={currentSession()?.cwd}>
              <button class="pill" onClick={() => setRoute({ kind: 'files', dir: currentSession()!.cwd })}>Folder</button>
            </Show>
          </div>

          <Show when={currentTab() === 'chat'}>
            <div class="scroll-body" ref={msgScrollRef}>
              <MessageView
                messages={messages()}
                hasMore={hasMore()}
                loadingMore={loadingMore()}
                onLoadMore={handleLoadMore}
                onOpenFile={setPreviewPath}
                liveStreamText={liveStream()}
              />
            </div>
            <Composer
              sessionId={currentChatId()!}
              onSend={handleSend}
              onStop={() => void interruptChat(currentChatId()!)}
              isActive={!!currentSession()?.isActive}
            />
          </Show>

          <Show when={currentTab() === 'page'}>
            <FrontPageTab sessionId={currentChatId()!} refreshTick={frontTick()} onOpenFile={setPreviewPath} confirm={askConfirm} />
          </Show>

          <Show when={currentTab() === 'sidecar'}>
            <SidecarTab sessionId={currentChatId()!} cwd={currentSession()?.cwd || ''} agents={agents()}
              onOpenChat={id => setRoute({ kind: 'chat', id, tab: 'chat' })} confirm={askConfirm} />
          </Show>

          <Show when={currentTab() === 'diff'}>
            <DiffTab sessionId={currentChatId()!} />
          </Show>

          <Show when={currentTab() === 'terminal'}>
            <Suspense fallback={<div style={{ padding: '20px', color: 'var(--text-muted)' }}>Loading terminal…</div>}>
              <Terminal sessionId={currentChatId()!} />
            </Suspense>
          </Show>
        </Show>

        <Show when={route().kind === 'inbox'}>
          <InboxView refreshTick={inboxTick()} onOpenChat={id => setRoute({ kind: 'chat', id, tab: 'chat' })} onUnreadChange={setInboxUnread} />
        </Show>
        <Show when={route().kind === 'wiki'}>
          <WikiView initialPage={(route() as any).page} />
        </Show>
        <Show when={route().kind === 'files'}>
          <FilesView initialDir={(route() as any).dir} onOpenFile={setPreviewPath} />
        </Show>
        <Show when={route().kind === 'scheduler'}>
          <SchedulerView confirm={askConfirm} />
        </Show>
        <Show when={route().kind === 'costs'}>
          <CostsView onOpenChat={id => setRoute({ kind: 'chat', id, tab: 'chat' })} />
        </Show>
      </main>

      <FilePreviewDrawer path={previewPath()} onClose={() => setPreviewPath(null)} />
      <Modal spec={modalSpec()} onClose={() => setModalSpec(null)} />
    </div>
  )
}
