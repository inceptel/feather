import { QuickBar } from '../quick/QuickSend'
import { ModelLabel } from './ModelLabel'
import { agentName } from '../mobile/library'
import type { QuickSend } from '../quick/send'
import { Show } from 'solid-js'
import type { ChatModel, PinMeta, SessionItem } from '../api'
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
  model?: ChatModel
  quick: QuickSend
  route: RouteView
  currentChatId: string | null
  currentSession: SessionItem | null
  pins: Record<string, PinMeta>
  menuOpen: boolean
  buildStamp: string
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
    <header class="topbar">
      <button class="btn btn-icon menu-btn" aria-label="Menu" onClick={props.onOpenMenu}>☰</button>
      <Show when={props.route.kind === 'chat'} fallback={
        <div class="topbar-title">
          <strong>Feather</strong>
          <span>{props.route.kind === 'shell' ? 'terminal (bash)' : props.route.kind}{props.buildStamp ? ` · ${props.buildStamp}` : ''}</span>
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
      <QuickBar quick={props.quick}/>
      <Show when={props.route.kind === 'chat'}>
        <button class={`btn ${props.currentSession?.autopilot?.enabled ? 'btn-danger' : ''}`} onClick={() => void props.onToggleAutopilot()}>
          {props.currentSession?.autopilot?.enabled ? 'Stop auto' : 'Keep working'}
        </button>
        <div class="overflow-wrap">
          <button class="btn btn-icon" aria-label="Chat actions" title="More actions" onClick={props.onToggleOverflow}>⋯</button>
          <Show when={props.menuOpen}>
            <div class="overflow-backdrop" onClick={props.onCloseOverflow} />
            <div class="overflow-menu" role="menu">
              <a class="overflow-item" href={'#' + props.currentChatId} target="_blank" rel="noopener" onClick={props.onCloseOverflow}>↗ Open in new tab</a>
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
    </header>
  )
}
