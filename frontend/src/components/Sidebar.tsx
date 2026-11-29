import { For, Show, createSignal } from 'solid-js'
import type { AgentInfo, PinMeta, QuickLink, SessionItem } from '../api'

export type RouteView =
  | { kind: 'inbox' }
  | { kind: 'chat'; id: string; tab?: 'chat' | 'page' | 'diff' | 'sidecar' | 'terminal' }
  | { kind: 'wiki'; page?: string }
  | { kind: 'files'; dir?: string }
  | { kind: 'scheduler' }
  | { kind: 'costs' }

function relTime(iso: string): string {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

export function Sidebar(props: {
  open: boolean
  onClose: () => void
  route: RouteView
  onNavigate: (r: RouteView) => void
  agents: AgentInfo[]
  sessions: SessionItem[]
  pins: Record<string, PinMeta>
  quickLinks: QuickLink[]
  inboxUnread: number
  searchQuery: string
  onSearch: (q: string) => void
  onNewChat: (agent?: string) => void
  creating: boolean
  onAddQuickLink: () => void
  onRemoveQuickLink: (index: number) => void
}) {
  const [subTab, setSubTab] = createSignal<'chats' | 'links'>('chats')
  const [agentMenu, setAgentMenu] = createSignal(false)

  const pinnedList = () => props.sessions.filter(s => props.pins[s.id]?.pinned)
  const unpinnedList = () => props.searchQuery.trim()
    ? props.sessions
    : props.sessions.filter(s => !props.pins[s.id]?.pinned)

  function openChat(s: SessionItem) {
    const pin = props.pins[s.id]
    const tab = pin?.openPage && s.hasFrontPage ? 'page' : 'chat'
    props.onNavigate({ kind: 'chat', id: s.id, tab })
    props.onClose()
  }

  return (
    <>
      <div class={`sidebar-backdrop ${props.open ? 'open' : ''}`} onClick={props.onClose} />
      <aside class={`sidebar ${props.open ? 'open' : ''}`} data-testid="sidebar">
        <div class="sidebar-head">
          <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
            <strong style={{ 'font-size': '16px', flex: '1' }}>Feather <span style={{ color: 'var(--accent)', 'font-size': '12px' }}>v3</span></strong>
            <div style={{ display: 'flex', position: 'relative' }}>
              <button class="btn btn-primary" disabled={props.creating} onClick={() => { props.onNewChat(); props.onClose() }}>
                {props.creating ? 'Starting…' : '+ Chat'}
              </button>
              <button class="btn btn-primary" aria-label="Choose agent" disabled={props.creating}
                style={{ 'margin-left': '2px', padding: '6px 9px' }}
                onClick={() => setAgentMenu(!agentMenu())}>▾</button>
              <Show when={agentMenu()}>
                <div class="card" style={{ position: 'absolute', top: '44px', right: '0', width: '210px', 'z-index': '60', padding: '6px', gap: '2px' }}>
                  <For each={props.agents.filter(a => a.available)}>{(a) => (
                    <button class="btn btn-ghost" style={{ 'justify-content': 'flex-start', width: '100%' }}
                      onClick={() => { setAgentMenu(false); props.onNewChat(a.id); props.onClose() }}>
                      <span class="dot" style={{ background: a.color }} />
                      <span>{a.label}</span>
                    </button>
                  )}</For>
                </div>
              </Show>
            </div>
          </div>

          <nav class="nav-grid">
            <button class={`nav-btn ${props.route.kind === 'inbox' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'inbox' }); props.onClose() }}>
              Inbox <Show when={props.inboxUnread > 0}><span class="badge badge-alert">{props.inboxUnread}</span></Show>
            </button>
            <button class={`nav-btn ${props.route.kind === 'wiki' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'wiki' }); props.onClose() }}>Wiki</button>
            <button class={`nav-btn ${props.route.kind === 'files' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'files' }); props.onClose() }}>Files</button>
            <button class={`nav-btn ${props.route.kind === 'scheduler' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'scheduler' }); props.onClose() }}>Jobs</button>
            <button class={`nav-btn ${props.route.kind === 'costs' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'costs' }); props.onClose() }}>Costs</button>
            <a class="nav-btn" href="/voice/" target="_blank" rel="noopener">Voice ↗</a>
          </nav>

          <div style={{ display: 'flex', gap: '4px' }}>
            <button class={`pill ${subTab() === 'chats' ? 'active' : ''}`} style={{ flex: '1', 'justify-content': 'center' }} onClick={() => setSubTab('chats')}>Chats</button>
            <button class={`pill ${subTab() === 'links' ? 'active' : ''}`} style={{ flex: '1', 'justify-content': 'center' }} onClick={() => setSubTab('links')}>
              Proxy Links ({props.quickLinks.length})
            </button>
          </div>
        </div>

        <Show when={subTab() === 'chats'}>
          <div style={{ padding: '8px 12px', 'border-bottom': '1px solid var(--border-subtle)' }}>
            <input class="search-input" placeholder="Search all chats…" value={props.searchQuery}
              onInput={e => props.onSearch(e.currentTarget.value)}
              onKeyDown={e => { if (e.key === 'Escape') props.onSearch('') }} />
          </div>
          <div class="sidebar-scroll">
            <Show when={!props.searchQuery.trim() && pinnedList().length > 0}>
              <div class="section-label">Pinned</div>
              <For each={pinnedList()}>{(s) => (
                <button class={`chat-row ${props.route.kind === 'chat' && props.route.id === s.id ? 'active' : ''}`} onClick={() => openChat(s)}>
                  <div class="chat-row-top">
                    <Show when={s.isActive}><span class="dot" style={{ background: 'var(--accent)' }} /></Show>
                    <span class="chat-row-title">{s.title}</span>
                    <Show when={s.hasFrontPage}><span title="Has Front Page" style={{ 'font-size': '11px' }}>▤</span></Show>
                    <span class={`badge badge-${s.agent}`}>{s.agent}</span>
                  </div>
                </button>
              )}</For>
            </Show>

            <div class="section-label">{props.searchQuery.trim() ? `Matches (${unpinnedList().length})` : 'Recent Chats'}</div>
            <For each={unpinnedList()} fallback={<div style={{ padding: '16px', color: 'var(--text-muted)', 'font-size': '13px' }}>No chats found.</div>}>{(s) => (
              <button class={`chat-row ${props.route.kind === 'chat' && props.route.id === s.id ? 'active' : ''}`} onClick={() => openChat(s)}>
                <div class="chat-row-top">
                  <Show when={s.isActive}><span class="dot" style={{ background: 'var(--accent)' }} /></Show>
                  <span class="chat-row-title">{s.title}</span>
                  <Show when={s.hasFrontPage}><span title="Has Front Page" style={{ 'font-size': '11px' }}>▤</span></Show>
                  <Show when={s.autopilot?.enabled}><span class="badge" style={{ background: 'rgba(240,180,76,0.2)', color: 'var(--warn)' }}>auto</span></Show>
                  <span class={`badge badge-${s.agent}`}>{s.agent}</span>
                  <span class="chat-row-time">{relTime(s.updatedAt)}</span>
                </div>
                <Show when={s.match}>{(m) => (
                  <div class="chat-row-snippet">
                    <For each={m().snippet}>{(p) => p.match ? <mark>{p.text}</mark> : p.text}</For>
                  </div>
                )}</Show>
              </button>
            )}</For>
          </div>
        </Show>

        <Show when={subTab() === 'links'}>
          <div class="sidebar-scroll" style={{ padding: '10px 12px', display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
            <button class="btn btn-primary" style={{ width: '100%' }} onClick={props.onAddQuickLink}>+ Add Proxy / Quick Link</button>
            <For each={props.quickLinks}>{(link, i) => (
              <div style={{ display: 'flex', gap: '6px', 'align-items': 'center' }}>
                <a class="btn" style={{ flex: '1', 'justify-content': 'space-between', 'text-decoration': 'none' }}
                  href={link.url} target={link.url.startsWith('/') ? '_self' : '_blank'} rel="noopener">
                  <span>{link.label}</span>
                  <span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>{link.url.length > 26 ? `${link.url.slice(0, 26)}…` : link.url}</span>
                </a>
                <button class="btn btn-ghost btn-icon" aria-label={`Remove ${link.label}`} onClick={() => props.onRemoveQuickLink(i())}>×</button>
              </div>
            )}</For>
          </div>
        </Show>
      </aside>
    </>
  )
}
