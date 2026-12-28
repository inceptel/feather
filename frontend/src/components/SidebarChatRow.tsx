import { For, Show, createSignal } from 'solid-js'
import type { ChatModel, SessionItem } from '../api'
import { ChatLink } from './ChatLink'
import { Count, Icon } from './Icon'
import { ModelLabel } from './ModelLabel'
import { agyName } from '../lib/agentLabel'

function relTime(iso: string): string {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

export function SidebarChatRow(props: {
  chat: SessionItem
  active: boolean
  frontFirst: boolean
  model?: ChatModel
  onOpen: () => void
  onOpenSidecar: () => void
  onRename: (title: string) => void
}) {
  const s = props.chat
  const [editing, setEditing] = createSignal(false)
  const [name, setName] = createSignal('')
  const sidecars = () => (s.sidecars || []).reduce((sum, g) => sum + (g.peers?.length || 0), 0)

  function commit() {
    if (!editing()) return
    const next = name().trim()
    setEditing(false)
    if (next && next !== s.title) props.onRename(next)
  }
  function openSidecar(e: Event) {
    e.preventDefault()
    e.stopPropagation()
    props.onOpenSidecar()
  }

  return <div class="chat-row-shell" classList={{ active: props.active }}>
    <Show when={!editing()} fallback={
      <div class="chat-row">
        <input class="search-input chat-rename" value={name()} onClick={e => e.stopPropagation()} onInput={e => setName(e.currentTarget.value)} onBlur={commit}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Enter') commit()
            else if (e.key === 'Escape') setEditing(false)
          }}
          ref={el => queueMicrotask(() => { el.focus(); el.select() })}/>
      </div>
    }>
      <div class="chat-choice">
        <ChatLink chatId={s.id} suffix={props.frontFirst ? '/files' : ''} class={`chat-row ${props.active ? 'active' : ''}`} open={props.onOpen}
          onDblClick={e => { e.stopPropagation(); setName(s.title); setEditing(true) }}>
          <div class="chat-row-top">
            <Show when={s.isActive}><span class="dot dot-live"/></Show>
            <span class="chat-row-title">{s.title}</span>
            <Show when={s.hasFrontPage}><span class="chat-row-mark" title="Has Front Page"><Icon name="page" size={14}/></span></Show>
            <Show when={s.autopilot?.enabled}><span class="badge badge-auto">auto</span></Show>
            <Show when={sidecars() > 0}>
              <span role="button" tabIndex={0} class="sidebar-sidecar-badge" data-testid="sidebar-sidecar-count"
                title={`${sidecars()} ${sidecars() === 1 ? 'sidecar' : 'sidecars'} — open Sidecar tab`}
                onClick={openSidecar} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') openSidecar(e) }}>
                <Icon name="sidecar" size={13}/><Count n={sidecars()}/>
              </span>
            </Show>
            <span class={`badge badge-${s.agent}`}>{s.agent === 'agy' ? agyName() : s.agent}</span>
            <span class="chat-row-time">{relTime(s.updatedAt)}</span>
          </div>
          <Show when={!s.match && (s.hasTmux || s.isActive) && props.model}>{info => <ModelLabel info={info()}/>}</Show>
          <Show when={s.match}>{m => (
            <div class="chat-row-snippet"><For each={m().snippet}>{p => p.match ? <mark>{p.text}</mark> : p.text}</For></div>
          )}</Show>
        </ChatLink>
        <a class="chat-new-tab" href={'#' + s.id} target="_blank" rel="noopener" title="Open chat in new tab" aria-label={'Open ' + s.title + ' in new tab'}><Icon name="open" size={17}/></a>
      </div>
    </Show>
  </div>
}
