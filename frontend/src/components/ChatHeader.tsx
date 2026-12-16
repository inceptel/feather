import { Show } from 'solid-js'
import type { PinMeta, SessionItem } from '../api'
import { apiUrl } from '../lib/path'
import type { RouteView } from './Sidebar'
import { MocapMenuItem } from './VoiceMotionBar'
import { KeyboardBumpControl } from './KeyboardBumpControl'

export function ChatStatusBanners(props: {
  visible: boolean
  reconnecting: boolean
  loadError: string | null
  showingCached: boolean
  onRetry: () => void
}) {
  return (
    <>
      <Show when={props.visible && props.reconnecting}>
        <div class="reconnect-banner">Reconnecting to chat stream…</div>
      </Show>
      <Show when={props.visible && props.loadError}>
        <div class="load-error-banner" role="alert">
          <span>{props.showingCached ? `Offline — showing cached messages (${props.loadError})` : props.loadError}</span>
          <button class="btn" onClick={props.onRetry}>Retry</button>
        </div>
      </Show>
    </>
  )
}

export function ChatHeader(props: {
  route: RouteView
  currentChatId: string | null
  currentSession: SessionItem | null
  pins: Record<string, PinMeta>
  menuOpen: boolean
  buildStamp: string
  capturingBug?: boolean
  onCaptureBug: () => void
  onOpenMenu: () => void
  onToggleOverflow: () => void
  onCloseOverflow: () => void
  onToggleAutopilot: () => Promise<void>
  onTogglePin: () => Promise<void>
  onRename: () => Promise<void>
  onInterrupt: () => Promise<void>
  onResume: () => Promise<void>
  onArchive: () => Promise<void>
}) {
  return (
    <header class={`topbar ${props.route.kind === 'inbox' ? 'topbar-daylight' : ''}`}>
      <button class="btn btn-icon menu-btn" aria-label="Menu" onClick={props.onOpenMenu}>☰</button>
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
        <button class={`btn ${props.currentSession?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={() => void props.onToggleAutopilot()}>
          {props.currentSession?.autopilot?.enabled ? 'Stop auto' : 'Keep working'}
        </button>
        <div class="overflow-wrap">
          <button class="btn btn-icon" aria-label="Chat actions" title="More actions" onClick={props.onToggleOverflow}>⋯</button>
          <Show when={props.menuOpen}>
            <div class="overflow-backdrop" onClick={props.onCloseOverflow} />
            <div class="overflow-menu" role="menu">
              <button class="overflow-item" onClick={() => { props.onCloseOverflow(); void props.onTogglePin() }}>
                {props.pins[props.currentChatId || '']?.pinned ? '★ Unpin chat' : '☆ Pin chat'}
              </button>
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
    </header>
  )
}
