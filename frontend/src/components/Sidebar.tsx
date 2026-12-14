import { ModelLabel } from './ModelLabel'
import { ChatLink } from './ChatLink'
import { For, Show, createMemo, createSignal } from 'solid-js'
import {
  COLLAPSED_SECTIONS_KEY,
  NAV_EXPANDED_KEY,
  readBoolPref,
  readStringSetPref,
  toggleInSet,
  writeBoolPref,
  writeStringSetPref,
} from '../lib/sidebarPrefs'
import { hasEarlierApp } from '../lib/navigation'
import type { AgentInfo, ChatModel, PinMeta, QuickLink, SessionItem } from '../api'

export type RouteView =
  | { kind: 'inbox' }
  | { kind: 'brief' }
  | { kind: 'chat'; id: string; tab?: 'chat' | 'page' | 'diff' | 'sidecar' | 'terminal' }
  | { kind: 'wiki'; page?: string }
  | { kind: 'files'; dir?: string }
  | { kind: 'scheduler' }
  | { kind: 'costs' }
  | { kind: 'shell' }

function relTime(iso: string): string {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

function dateBucket(iso: string): 'Today' | 'Yesterday' | 'This Week' | 'Older' {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 'Older'
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (ms >= startToday) return 'Today'
  if (ms >= startToday - 86_400_000) return 'Yesterday'
  if (ms >= startToday - 7 * 86_400_000) return 'This Week'
  return 'Older'
}

export function Sidebar(props: {
  modelFor: (id:string) => ChatModel | undefined
  open: boolean
  desktopCollapsed?: boolean
  onClose: () => void
  route: RouteView
  onNavigate: (r: RouteView) => void
  agents: AgentInfo[]
  onOpenAgentMenu: () => void
  sessions: SessionItem[]
  pins: Record<string, PinMeta>
  quickLinks: QuickLink[]
  inboxUnread: number
  searchQuery: string
  onSearch: (q: string) => void
  showArchived: boolean
  onToggleArchived: () => void
  onRestoreChat: (id: string) => void
  onRenameChat: (id: string, title: string) => void
  onNewChat: (agent?: string) => void
  creating: boolean
  startFailed: boolean
  onAddQuickLink: () => void
  onRemoveQuickLink: (index: number) => void
}) {
  const [subTab, setSubTab] = createSignal<'chats' | 'links'>('chats')
  const [agentMenu, setAgentMenu] = createSignal(false)
  const [navExpanded, setNavExpanded] = createSignal(readBoolPref(NAV_EXPANDED_KEY, false))
  const [collapsedSections, setCollapsedSections] = createSignal<Set<string>>(readStringSetPref(COLLAPSED_SECTIONS_KEY))
  const [editingId, setEditingId] = createSignal<string | null>(null)
  const [editingVal, setEditingVal] = createSignal('')

  const moreRouteActive = () => ['wiki', 'files', 'scheduler', 'costs', 'shell'].includes(props.route.kind)
  const toggleNav = () => { const next = !navExpanded(); setNavExpanded(next); writeBoolPref(NAV_EXPANDED_KEY, next) }
  const isSectionCollapsed = (key: string) => !props.searchQuery.trim() && collapsedSections().has(key)
  const toggleSection = (key: string) => {
    const next = toggleInSet(collapsedSections(), key)
    setCollapsedSections(next)
    writeStringSetPref(COLLAPSED_SECTIONS_KEY, next)
  }

  const visibleSessions = createMemo(() => {
    const q = props.searchQuery.trim()
    return props.sessions.filter(s => {
      if (s.archived) return false
      if (!q && (s.isSidecarPeer || s.automated)) return false
      return true
    })
  })

  const archivedList = createMemo(() => props.sessions.filter(s => s.archived))
  const pinnedList = createMemo(() => visibleSessions().filter(s => props.pins[s.id]?.pinned))
  const unpinnedList = createMemo(() => props.searchQuery.trim()
    ? visibleSessions()
    : visibleSessions().filter(s => !props.pins[s.id]?.pinned))

  const groupedUnpinned = createMemo(() => {
    if (props.searchQuery.trim()) return [{ label: `Matches (${unpinnedList().length})`, items: unpinnedList() }]
    const buckets: Record<string, SessionItem[]> = { Today: [], Yesterday: [], 'This Week': [], Older: [] }
    for (const s of unpinnedList()) buckets[dateBucket(s.updatedAt)].push(s)
    return Object.entries(buckets).filter(([, items]) => items.length > 0).map(([label, items]) => ({ label, items }))
  })

  function frontFirst(s: SessionItem) {
    return props.pins[s.id]?.openPage && s.hasFrontPage
  }

  function openChat(s: SessionItem) {
    if (editingId() === s.id) return
    const tab = frontFirst(s) ? 'page' : 'chat'
    props.onNavigate({ kind: 'chat', id: s.id, tab })
    props.onClose()
  }

  function startInlineRename(e: MouseEvent, s: SessionItem) {
    e.stopPropagation()
    setEditingId(s.id)
    setEditingVal(s.title)
  }

  function commitInlineRename({ id, title }: SessionItem) {
    if (editingId() !== id) return
    const next = editingVal().trim()
    setEditingId(null)
    if (next && next !== title) props.onRenameChat(id, next)
  }

  function renderChatRow(s: SessionItem) {
    const isActiveRoute = () => props.route.kind === 'chat' && props.route.id === s.id
    return (
      <div>
        <Show when={editingId() !== s.id} fallback={
          <div class="chat-row">
            <input
              class="search-input"
              style={{ padding: '2px 6px', 'font-size': '13px', 'min-height': '26px', flex: '1' }}
              value={editingVal()}
              onClick={e => e.stopPropagation()}
              onInput={e => setEditingVal(e.currentTarget.value)}
              onBlur={() => commitInlineRename(s)}
              onKeyDown={e => {
                e.stopPropagation()
                if (e.key === 'Enter') commitInlineRename(s)
                else if (e.key === 'Escape') setEditingId(null)
              }}
              ref={el => queueMicrotask(() => { el.focus(); el.select() })}
            />
          </div>
        }>
          <div class="chat-choice">
            <ChatLink chatId={s.id} suffix={frontFirst(s) ? '/files' : ''}
              class={`chat-row ${isActiveRoute() ? 'active' : ''}`}
              open={() => openChat(s)} onDblClick={e => startInlineRename(e, s)}>
              <div class="chat-row-top">
                <Show when={s.isActive}><span class="dot" style={{ background: 'var(--accent)' }} /></Show>
                <span class="chat-row-title">{s.title}</span>
                <Show when={s.hasFrontPage}><span title="Has Front Page" style={{ 'font-size': '11px' }}>▤</span></Show>
                <Show when={s.autopilot?.enabled}><span class="badge" style={{ background: 'rgba(240,180,76,0.2)', color: 'var(--warn)' }}>auto</span></Show>
                <span class={`badge badge-${s.agent}`}>{s.agent}</span>
                <span class="chat-row-time">{relTime(s.updatedAt)}</span>
              </div>
              <Show when={!s.match && (s.hasTmux || s.isActive) && props.modelFor(s.id)}>{info=>
                <ModelLabel info={info()}/>
              }</Show>
              <Show when={s.match}>{(m) => (
                <div class="chat-row-snippet">
                  <For each={m().snippet}>{(p) => p.match ? <mark>{p.text}</mark> : p.text}</For>
                </div>
              )}</Show>
            </ChatLink>
            <a class="chat-new-tab" href={'#' + s.id} target="_blank" rel="noopener"
              title="Open chat in new tab" aria-label={'Open ' + s.title + ' in new tab'}>↗</a>
          </div>
        </Show>

        <Show when={(s.sidecars?.length || 0) > 0}>
          <div class="nested-sidecars">
            <For each={s.sidecars}>{(g) => (
              <div class="nested-sidecar-row">
                <ChatLink chatId={s.id} suffix="/sidecar"
                  class="nested-sidecar-link"
                  open={() => { props.onNavigate({ kind: 'chat', id: s.id, tab: 'sidecar' }); props.onClose() }}
                  title="Open Sidecar thread"
                >
                  ↳ 🛰️
                </ChatLink>
                <For each={g.peers}>{(p) => (
                  <ChatLink chatId={p.sessionId}
                    class="nested-peer-chip"
                    open={() => { props.onNavigate({ kind: 'chat', id: p.sessionId, tab: 'chat' }); props.onClose() }}
                    title={`Open ${p.role} chat`}
                  >
                    {p.role}
                  </ChatLink>
                )}</For>
              </div>
            )}</For>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <>
      <div class={`sidebar-backdrop ${props.open ? 'open' : ''}`} onClick={props.onClose} />
      <aside class={`sidebar ${props.open ? 'open' : ''} ${props.desktopCollapsed ? 'collapsed' : ''}`} data-testid="sidebar">
        <div class="sidebar-head">
          <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
            <strong style={{ 'font-size': '16px', flex: '1' }}>Feather</strong>
            <div style={{ display: 'flex', position: 'relative' }}>
              <button class="btn btn-primary" title="Start a Codex chat in a new window" disabled={props.creating} onClick={() => { setAgentMenu(false); props.onNewChat(); props.onClose() }}>
                {props.creating ? 'Starting…' : '+ Chat'}
              </button>
              <button class="btn btn-primary" aria-label="Choose agent" disabled={props.creating}
                style={{ 'margin-left': '2px', padding: '6px 9px' }}
                onClick={() => {
                  if (!agentMenu()) props.onOpenAgentMenu()
                  setAgentMenu(!agentMenu())
                }}>▾</button>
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

          <Show when={props.startFailed}>
            <span role="alert">Couldn’t open the chat. Pick the same agent to retry.</span>
          </Show>
          <nav class="nav-grid">
            <button class={`nav-btn ${props.route.kind === 'inbox' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'inbox' }); props.onClose() }}>
              Inbox <Show when={props.inboxUnread > 0}><span class="badge badge-alert">{props.inboxUnread}</span></Show>
            </button>
            <button class={`nav-btn ${props.route.kind === 'brief' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'brief' }); props.onClose() }}>Brief</button>
            <button
              type="button"
              class={`nav-btn ${!navExpanded() && moreRouteActive() ? 'active' : ''}`}
              aria-expanded={navExpanded()}
              data-testid="nav-more-toggle"
              onClick={toggleNav}
            >
              {navExpanded() ? 'Less ▴' : 'More ▾'}
            </button>
            <Show when={navExpanded()}>
              <button class={`nav-btn ${props.route.kind === 'wiki' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'wiki' }); props.onClose() }}>Wiki</button>
              <button class={`nav-btn ${props.route.kind === 'files' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'files' }); props.onClose() }}>Files</button>
              <button class={`nav-btn ${props.route.kind === 'scheduler' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'scheduler' }); props.onClose() }}>Jobs</button>
              <button class={`nav-btn ${props.route.kind === 'costs' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'costs' }); props.onClose() }}>Costs</button>
              <button class={`nav-btn ${props.route.kind === 'shell' ? 'active' : ''}`} onClick={() => { props.onNavigate({ kind: 'shell' }); props.onClose() }}>Terminal</button>
              <a class="nav-btn" href="/voice/" target="_blank" rel="noopener">Voice ↗</a>
            </Show>
          </nav>

          <div style={{ display: 'flex', gap: '4px' }}>
            <button class={`pill ${subTab() === 'chats' ? 'active' : ''}`} style={{ flex: '1', 'justify-content': 'center' }} onClick={() => setSubTab('chats')}>Chats</button>
            <button class={`pill ${subTab() === 'links' ? 'active' : ''}`} style={{ flex: '1', 'justify-content': 'center' }} onClick={() => setSubTab('links')}>
              Proxy Links ({props.quickLinks.length})
            </button>
          </div>
        </div>

        <Show when={subTab() === 'chats'}>
          <div style={{ padding: '8px 12px', 'border-bottom': '1px solid var(--border-subtle)', position: 'relative', display: 'flex', 'align-items': 'center' }}>
            <input class="search-input" style={{ 'padding-right': '30px' }} placeholder="Search all chats…" value={props.searchQuery}
              onInput={e => props.onSearch(e.currentTarget.value)}
              onKeyDown={e => { if (e.key === 'Escape') props.onSearch('') }} />
            <Show when={props.searchQuery}>
              <button type="button" class="search-clear-btn" aria-label="Clear search" onClick={() => props.onSearch('')}>×</button>
            </Show>
          </div>
          <div class="sidebar-scroll">
            <Show when={!props.searchQuery.trim() && pinnedList().length > 0}>
              <button
                type="button"
                class="section-toggle"
                aria-expanded={!isSectionCollapsed('Pinned')}
                onClick={() => toggleSection('Pinned')}
              >
                <span>{isSectionCollapsed('Pinned') ? '▸' : '▾'} Pinned</span>
                <span class="section-count">{pinnedList().length}</span>
              </button>
              <Show when={!isSectionCollapsed('Pinned')}>
                <For each={pinnedList()}>{renderChatRow}</For>
              </Show>
            </Show>

            <For each={groupedUnpinned()} fallback={<div style={{ padding: '16px', color: 'var(--text-muted)', 'font-size': '13px' }}>No chats found.</div>}>{(grp) => (
              <>
                <Show when={!props.searchQuery.trim()} fallback={<div class="section-label">{grp.label}</div>}>
                  <button
                    type="button"
                    class="section-toggle"
                    aria-expanded={!isSectionCollapsed(grp.label)}
                    onClick={() => toggleSection(grp.label)}
                  >
                    <span>{isSectionCollapsed(grp.label) ? '▸' : '▾'} {grp.label}</span>
                    <span class="section-count">{grp.items.length}</span>
                  </button>
                </Show>
                <Show when={!isSectionCollapsed(grp.label)}>
                  <For each={grp.items}>{renderChatRow}</For>
                </Show>
              </>
            )}</For>

            <div style={{ padding: '10px 12px', 'border-top': '1px solid var(--border-subtle)', 'margin-top': '8px' }}>
              <button class="btn btn-ghost" style={{ width: '100%', 'font-size': '12px' }} onClick={props.onToggleArchived}>
                {props.showArchived ? 'Hide archived chats' : 'Show archived chats'}
              </button>
              <Show when={props.showArchived}>
                <For each={archivedList()} fallback={<div class="muted" style={{ padding: '8px', 'font-size': '12px' }}>No archived chats.</div>}>{(s) => (
                  <div style={{ display: 'flex', 'align-items': 'center', gap: '4px', 'margin-top': '4px' }}>
                    <ChatLink chatId={s.id} class="chat-row" style={{ flex: '1', opacity: '0.75' }} open={() => openChat(s)}>
                      <div class="chat-row-top">
                        <span class="chat-row-title">{s.title}</span>
                        <span class={`badge badge-${s.agent}`}>{s.agent}</span>
                      </div>
                    </ChatLink>
                    <button class="btn" style={{ 'min-height': '32px', padding: '4px 8px', 'font-size': '11px' }} onClick={() => props.onRestoreChat(s.id)}>Restore</button>
                  </div>
                )}</For>
              </Show>
            </div>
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
        <div class="layout-access">
          <Show when={hasEarlierApp()}><a href="/legacy/">Earlier chat history</a></Show>
          <a class="phone-link" href={'?layout=mobile' + (props.route.kind === 'chat' ? '#' + props.route.id : '')}>Phone layout</a>
        </div>
      </aside>
    </>
  )
}
