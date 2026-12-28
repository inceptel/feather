import { QuickBar } from '../quick/QuickSend'
import { hasToday } from '../lib/navigation'
import { ModelLabel } from './ModelLabel'
import { agentName } from '../mobile/library'
import type { QuickSend } from '../quick/send'
import { Show, createSignal, createEffect } from 'solid-js'
import { ChatHelpers } from '../replies/ChatHelpers'
import type { ChatModel, PinMeta, SessionItem } from '../api'
import type { RouteView } from './Sidebar'
import { ChatOverflow } from './ChatOverflow'
import { Icon } from './Icon'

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

const PLACES: Record<RouteView['kind'], string> = { inbox: 'Inbox', brief: 'Brief', chat: 'Chat', wiki: 'Wiki', files: 'Files', scheduler: 'Jobs', costs: 'Usage', shell: 'Terminal' }

export function ChatHeader(props: {
  model?: ChatModel
  quick: QuickSend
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
  onResume: () => Promise<void>
  onArchive: () => Promise<void>
}) {
  const [helpersFor, openHelpers] = createSignal<string>()
  createEffect(() => { if (helpersFor() !== props.currentChatId) openHelpers(undefined) })
  return (
    <header class={`topbar ${props.route.kind === 'inbox' ? 'topbar-daylight' : ''}`}>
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
      <div class="topbar-actions">
        <Show when={hasToday()} fallback={<QuickBar quick={props.quick}/>}>
          <a class="btn" href="/friend/" target="feather-friend">Friend</a>
        </Show>
        <Show when={props.route.kind === 'chat'}>
          <button class={`btn topbar-auto ${props.currentSession?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={() => void props.onToggleAutopilot()}>
            <Show when={props.currentSession?.autopilot?.enabled} fallback="Keep working">
              Stop<span class="auto-label"> auto</span>
            </Show>
          </button>
          <ChatOverflow open={props.menuOpen} chatId={props.currentChatId} pinned={!!props.pins[props.currentChatId || '']?.pinned} promptsOnly={props.promptsOnly}
            onHelpers={props.currentSession ? () => openHelpers(props.currentSession?.id) : undefined}
            onKeepWorking={props.currentSession?.autopilot?.enabled ? undefined : props.onToggleAutopilot}
            onToggle={props.onToggleOverflow} onClose={props.onCloseOverflow} onTogglePromptsOnly={props.onTogglePromptsOnly} onTogglePin={props.onTogglePin}
            onRename={props.onRename} onInterrupt={props.onInterrupt} onResume={props.onResume} onArchive={props.onArchive}/>
        </Show>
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
        <button type="button" class="btn ask-toggle" aria-haspopup="dialog"
          aria-keyshortcuts="Control+Shift+k Meta+Shift+k" title="Ask (Ctrl or Command Shift K)" disabled={props.quick.blocked()} onClick={()=>props.quick.launch('ask')}>Ask</button>
      </div>
      <Show when={helpersFor() && helpersFor() === props.currentSession?.id}>
        <ChatHelpers session={props.currentSession} close={() => openHelpers(undefined)}/>
      </Show>
    </header>
  )
}
