import { ModelLabel } from './ModelLabel'
import { agentName } from '../mobile/library'
import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import { glide } from '../lib/glide'
import { isPhoneDevice } from '../lib/navigation'
import { fetchDiffStatus, type ChatModel, type PinMeta, type SessionItem } from '../api'
import type { ChatTab, RouteView } from './Sidebar'
import { ChatOverflow } from './ChatOverflow'
import { Count, Icon } from './Icon'

export function ChatStatusBanners(props: {
  visible: boolean
  loadError: string | null
  showingCached: boolean
  onRetry: () => void
}) {
  return (
    <Show when={props.visible && props.loadError}>
      <div class="load-error-banner" role="alert">
        <span>{props.showingCached ? `Offline — showing cached messages (${props.loadError})` : props.loadError}</span>
        <button class="btn" onClick={props.onRetry}>Retry</button>
      </div>
    </Show>
  )
}

const PLACES: Record<RouteView['kind'], string> = { inbox: 'Inbox', chat: 'Chat', wiki: 'Wiki', files: 'Files', scheduler: 'Jobs', costs: 'Usage', shell: 'Terminal' }

export function ChatHeader(props: {
  model?: ChatModel
  route: RouteView
  currentChatId: string | null
  currentSession: SessionItem | null
  pins: Record<string, PinMeta>
  menuOpen: boolean
  sidebarCollapsed?: boolean
  promptsOnly?: boolean
  buildStamp: string
  capturingBug?: boolean
  onCaptureBug: () => void
  onOpenMenu: () => void
  onToggleOverflow: () => void
  onCloseOverflow: () => void
  onTogglePromptsOnly: () => void
  onToggleAutopilot: () => Promise<void>
  onTogglePin: () => Promise<void>
  onRename: () => Promise<void>
  onInterrupt: () => Promise<void>
  working: boolean
  tab: ChatTab
  onTab: (tab: ChatTab) => void
  onFolder: () => void
  onArchive: () => Promise<void>
}) {
  const phone = isPhoneDevice()
  return (
    <header class="topbar">
      <Show when={phone && ['wiki', 'scheduler', 'files'].includes(props.route.kind)} fallback={
        <button
          type="button"
          class={`btn btn-icon menu-btn ${props.sidebarCollapsed ? 'is-collapsed' : ''}`}
          aria-label="Menu"
          aria-expanded={!props.sidebarCollapsed}
          title={props.sidebarCollapsed ? 'Expand sidebar (Command B)' : 'Collapse sidebar (Command B)'}
          onClick={props.onOpenMenu}
        >
          <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2" />
            <path d="M5.75 2.5v11" />
            <Show
              when={props.sidebarCollapsed}
              fallback={<path d="M3.75 5.25h.01M3.75 8h.01M3.75 10.75h.01" stroke-linecap="round" />}
            >
              <path d="M8.75 6l2 2-2 2" stroke-linecap="round" stroke-linejoin="round" />
            </Show>
          </svg>
        </button>
      }>
        <a class="btn btn-icon" aria-label="Back to More" href="?layout=mobile#more"><Icon name="left" size={19}/></a>
      </Show>
      <Show when={props.route.kind === 'chat'} fallback={
        <div class="topbar-title">
          <strong>{PLACES[props.route.kind]}</strong>
          <span>Feather{props.buildStamp ? ` · ${props.buildStamp}` : ''}</span>
        </div>
      }>
        <div class="topbar-title">
          <strong>{props.currentSession?.title || props.currentChatId?.slice(0, 8)}</strong>
          <span class="desktop-summary">
            {agentName(props.currentSession?.agent || '')}
            <Show when={props.model}>{info=><ModelLabel info={info()}/>}</Show>
            <Show when={props.currentSession?.cwd}><span class="desktop-cwd">· {props.currentSession?.cwd}</span></Show>
          </span>
        </div>
      </Show>
      <Show when={props.currentChatId}>{id =>
        <ChatTabs sessionId={id()} session={props.currentSession} tab={props.tab} pick={props.onTab} folder={props.onFolder}/>
      }</Show>
      <div class="topbar-actions">
        <button
          type="button"
          class="btn btn-icon bug-capture-btn"
          aria-label="Screenshot bug report"
          title="Capture screenshot & file bug"
          disabled={props.capturingBug}
          onClick={props.onCaptureBug}
        >
          {props.capturingBug ? <Icon name="loading" size={19} class="spin"/> : <Icon name="camera" size={19}/>}
        </button>
        <Show when={props.route.kind === 'chat' && props.currentChatId}>{id =>
          <ChatOverflow open={props.menuOpen} chatId={id()} session={props.currentSession}
            pinned={!!props.pins[id()]?.pinned} promptsOnly={props.promptsOnly} working={props.working}
            onKeepWorking={props.onToggleAutopilot} onTab={props.onTab} onToggle={props.onToggleOverflow}
            onClose={props.onCloseOverflow} onTogglePromptsOnly={props.onTogglePromptsOnly} onTogglePin={props.onTogglePin}
            onRename={props.onRename} onInterrupt={props.onInterrupt} onArchive={props.onArchive}/>
        }</Show>
      </div>
    </header>
  )
}

function ChatTabs(props: {
  sessionId: string
  session: SessionItem | null
  tab: ChatTab
  pick: (tab: ChatTab) => void
  folder: () => void
}) {
  let tabs!: HTMLDivElement
  glide(() => tabs, '.pill.active')
  const [changed, setChanged] = createSignal('')
  const statusKey = createMemo(() => {
    const s = props.session
    return s?.cwd && props.tab === 'chat' ? s.id + s.updatedAt : ''
  })
  createEffect(() => {
    if (!statusKey()) return
    const id = props.sessionId
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const status = await fetchDiffStatus(id, signal)
        if (!signal.aborted) setChanged(status.changed ? id : '')
      } catch (error) {
        if (!signal.aborted) console.warn('[workspace] could not check for changes', error)
      }
    }, 250)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })
  const peers = () => (props.session?.sidecars || []).reduce((n, g) => n + (g.peers?.length || 0), 0)
  return (
    <div class="pill-tabs" ref={tabs}>
      <button class={`pill ${props.tab === 'chat' ? 'active' : ''}`} onClick={() => props.pick('chat')}><Icon name="message" size={15}/>Chat</button>
      <button class={`pill ${props.tab === 'terminal' ? 'active' : ''}`} onClick={() => props.pick('terminal')}><Icon name="terminal" size={15}/>Terminal</button>
      <button class="pill" onClick={props.folder}><Icon name="folder" size={15}/>Folder</button>
      <Show when={props.tab === 'sidecar' || props.session?.sidecars?.length || props.session?.isSidecarPeer}>
        <button class={`pill ${props.tab === 'sidecar' ? 'active' : ''}`} onClick={() => props.pick('sidecar')}>
          <Icon name="sidecar" size={15}/>Sidecar
          <Show when={peers() > 0}><Count n={peers()}/></Show>
        </button>
      </Show>
      <Show when={props.tab === 'diff' || changed() === props.sessionId}>
        <button class={`pill ${props.tab === 'diff' ? 'active' : ''}`} onClick={() => props.pick('diff')}><Icon name="diff" size={15}/>Diff</button>
      </Show>
      <Show when={props.tab === 'page' || props.session?.hasFrontPage || props.session?.hasLinks}>
        <button class={`pill ${props.tab === 'page' ? 'active' : ''}`} onClick={() => props.pick('page')}>
          <Icon name={props.session?.hasFrontPage ? 'page' : 'open'} size={15}/>{props.session?.hasFrontPage ? 'Page' : 'Links'}
        </button>
      </Show>
    </div>
  )
}
