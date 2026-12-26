import { Show, createSignal, createEffect } from 'solid-js'
import { ChatHelpers } from '../replies/ChatHelpers'
import type { PinMeta, SessionItem } from '../api'
import { apiUrl } from '../lib/path'
import type { RouteView } from './Sidebar'
import { MocapMenuItem } from './VoiceMotionBar'
import { KeyboardBumpControl } from './KeyboardBumpControl'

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

export function ChatHeader(props: {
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
  onAsk: () => void
  askBlocked: boolean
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
        title={props.sidebarCollapsed ? 'Expand sidebar (⌘B)' : 'Collapse sidebar (⌘B)'}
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
          <strong>Feather v3</strong>
          <span>{props.route.kind === 'shell' ? 'terminal (bash)' : props.route.kind}{props.buildStamp ? ` · ${props.buildStamp}` : ''}</span>
        </div>
      }>
        <div class="topbar-title">
          <strong>{props.currentSession?.title || props.currentChatId?.slice(0, 8)}</strong>
          <span>{props.currentSession?.agent || 'chat'} · {props.currentSession?.cwd || ''}</span>
        </div>
        <button class={`btn topbar-auto ${props.currentSession?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={() => void props.onToggleAutopilot()}>
          <Show when={props.currentSession?.autopilot?.enabled} fallback="Keep working">
            Stop<span class="auto-label"> auto</span>
          </Show>
        </button>
        <div class="overflow-wrap">
          <button class="btn btn-icon" aria-label="Chat actions" title="More actions" onClick={props.onToggleOverflow}>⋯</button>
          <Show when={props.menuOpen}>
            <button type="button" class="overflow-backdrop" aria-label="Close chat actions" onClick={props.onCloseOverflow} />
            <div class="overflow-menu" role="menu">
              <button class="overflow-item" onClick={() => { props.onCloseOverflow(); void props.onTogglePin() }}>
                {props.pins[props.currentChatId || '']?.pinned ? '★ Unpin chat' : '☆ Pin chat'}
              </button>
              <button
                type="button"
                class={`overflow-item overflow-toggle ${props.promptsOnly ? 'is-on' : ''}`}
                data-testid="toggle-prompts-only"
                onClick={() => { props.onCloseOverflow(); props.onTogglePromptsOnly() }}
              >
                <span style={{ flex: '1' }}>💬 Prompts only</span>
                <span class="overflow-state">{props.promptsOnly ? 'On' : 'Off'}</span>
              </button>
              <Show when={!props.currentSession?.autopilot?.enabled}>
                <button class="overflow-item compact-auto" onClick={() => { props.onCloseOverflow(); void props.onToggleAutopilot() }}>Keep working</button>
              </Show>
              <Show when={props.currentSession}>
                <button class="overflow-item" onClick={() => { props.onCloseOverflow(); openHelpers(props.currentSession?.id) }}>Chat helpers</button>
              </Show>
              <button class="overflow-item" onClick={() => { props.onCloseOverflow(); void props.onRename() }}>✎ Rename chat</button>
              <button class="overflow-item" onClick={() => { props.onCloseOverflow(); window.open(apiUrl(`/api/sessions/${props.currentChatId}/export`), '_blank') }}>⬇ Export Markdown</button>
              <button class="overflow-item" onClick={() => { props.onCloseOverflow(); void props.onInterrupt() }}>⏹ Interrupt (Ctrl+C)</button>
              <button class="overflow-item" onClick={() => { props.onCloseOverflow(); void props.onResume() }}>↻ Resume tmux</button>
              <MocapMenuItem onDone={props.onCloseOverflow} />
              <KeyboardBumpControl />
              <div class="overflow-sep" />
              <button class="overflow-item danger" onClick={() => { props.onCloseOverflow(); void props.onArchive() }}>🗑 Archive chat</button>
            </div>
          </Show>
        </div>
      </Show>
      <button type="button" class="btn ask-toggle" aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog"
        title="Ask (Ctrl or ⌘ K)" disabled={props.askBlocked} onClick={props.onAsk}>Ask</button>
      <button
        type="button"
        class="btn btn-icon bug-capture-btn"
        aria-label="Screenshot bug report"
        title="Capture screenshot & file bug"
        disabled={props.capturingBug}
        onClick={props.onCaptureBug}
      >
        {props.capturingBug ? '…' : '📸'}
      </button>
      <Show when={helpersFor() && helpersFor() === props.currentSession?.id}>
        <ChatHelpers session={props.currentSession} close={() => openHelpers(undefined)}/>
      </Show>
    </header>
  )
}
