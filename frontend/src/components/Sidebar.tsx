import { For, Show, createMemo, createSignal } from 'solid-js'
import type { AgentInfo, PinMeta, QuickLink, SessionItem } from '../api'
import {
  COLLAPSED_SECTIONS_KEY,
  NAV_EXPANDED_KEY,
  readBoolPref,
  readStringSetPref,
  toggleInSet,
  writeBoolPref,
  writeStringSetPref,
} from '../lib/sidebarPrefs'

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
  open: boolean
  desktopCollapsed?: boolean
  onClose: () => void
  onCollapse?: () => void
  route: RouteView
  onNavigate: (r: RouteView) => void
  agents: AgentInfo[]
  sessions: SessionItem[]
  pins: Record<string, PinMeta>
  quickLinks: QuickLink[]
  inboxUnread: number
  searchQuery: string
  searching?: boolean
  onSearch: (q: string) => void
  showArchived: boolean
  onToggleArchived: () => void
  onRestoreChat: (id: string) => void
  onRenameChat: (id: string, title: string) => void
  onNewChat: (agent?: string) => void
  creating: boolean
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
  const unpinnedList = createMemo(() => {
    const q = props.searchQuery.trim().toLowerCase()
    if (!q) return visibleSessions().filter(s => !props.pins[s.id]?.pinned)
    if (props.searching) {
      return visibleSessions().filter(s =>
        (s.title || '').toLowerCase().includes(q) || (s.cwd || '').toLowerCase().includes(q),
      )
    }
    return visibleSessions()
  })

  const groupedUnpinned = createMemo(() => {
    if (props.searchQuery.trim()) {
      const label = props.searching
        ? `Searching… (${unpinnedList().length} title matches)`
        : `Matches (${unpinnedList().length})`
      return [{ label, items: unpinnedList() }]
    }
    const buckets: Record<string, SessionItem[]> = { Today: [], Yesterday: [], 'This Week': [], Older: [] }
    for (const s of unpinnedList()) buckets[dateBucket(s.updatedAt)].push(s)
    return Object.entries(buckets).filter(([, items]) => items.length > 0).map(([label, items]) => ({ label, items }))
  })

  function openChat(s: SessionItem) {
    if (editingId() === s.id) return
    const pin = props.pins[s.id]
    const tab = pin?.openPage && s.hasFrontPage ? 'page' : 'chat'
    props.onNavigate({ kind: 'chat', id: s.id, tab })
    props.onClose()
  }

  function startInlineRename(e: MouseEvent, s: SessionItem) {
    e.stopPropagation()
    setEditingId(s.id)
    setEditingVal(s.title)
  }

  function commitInlineRename(id: string) {
    const next = editingVal().trim()
    setEditingId(null)
    if (next) props.onRenameChat(id, next)
  }

  function renderChatRow(s: SessionItem) {
    const isActiveRoute = () => props.route.kind === 'chat' && props.route.id === s.id
    const sidecarCount = () => (s.sidecars || []).reduce((sum, g) => sum + (g.peers?.length || 0), 0)
    return (
      <div class={`chat-row-shell ${isActiveRoute() ? 'active' : ''}`}>
        <button
          class={`chat-row ${isActiveRoute() ? 'active' : ''}`}
          onClick={() => openChat(s)}
          onDblClick={e => startInlineRename(e, s)}
        >
          <div class="chat-row-top">
            <Show when={s.isActive}><span class="dot" style={{ background: 'var(--accent)' }} /></Show>
            <Show when={editingId() === s.id} fallback={<span class="chat-row-title">{s.title}</span>}>
              <input
                class="search-input"
                style={{ padding: '2px 6px', 'font-size': '13px', 'min-height': '26px', flex: '1' }}
                value={editingVal()}
                onClick={e => e.stopPropagation()}
                onInput={e => setEditingVal(e.currentTarget.value)}
                onBlur={() => commitInlineRename(s.id)}
                onKeyDown={e => {
                  if (e.key === 'Enter') commitInlineRename(s.id)
                  else if (e.key === 'Escape') setEditingId(null)
                }}
                autofocus
              />
            </Show>
            <Show when={s.hasFrontPage}><span title="Has Front Page" style={{ 'font-size': '11px' }}>▤</span></Show>
            <Show when={s.autopilot?.enabled}><span class="badge" style={{ background: 'rgba(240,180,76,0.2)', color: 'var(--warn)' }}>auto</span></Show>
            <Show when={sidecarCount() > 0}>
              <span
                role="button"
                tabIndex={0}
                class="sidebar-sidecar-badge"
                data-testid="sidebar-sidecar-count"
                title={`${sidecarCount()} ${sidecarCount() === 1 ? 'sidecar' : 'sidecars'} — open Sidecar tab`}
                onClick={(e) => {
                  e.stopPropagation()
                  props.onNavigate({ kind: 'chat', id: s.id, tab: 'sidecar' })
                  props.onClose()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    props.onNavigate({ kind: 'chat', id: s.id, tab: 'sidecar' })
                    props.onClose()
                  }
                }}
              >
                🛰 {sidecarCount()}
              </span>
            </Show>
            <span class={`badge badge-${s.agent}`}>{s.agent}</span>
            <span class="chat-row-time">{relTime(s.updatedAt)}</span>
          </div>
          <Show when={s.match} keyed>{(m) => (
            <div class="chat-row-snippet">
              <For each={m.snippet}>{(p) => p.match ? <mark>{p.text}</mark> : p.text}</For>
            </div>
          )}</Show>
        </button>
      </div>
    )
  }

  return (
    <>
      <div class={`sidebar-backdrop ${props.open ? 'open' : ''}`} onClick={props.onClose} />
      <aside class={`sidebar ${props.open ? 'open' : ''} ${props.desktopCollapsed ? 'collapsed' : ''}`} data-testid="sidebar">
        <div class="sidebar-head">
          <div class="sidebar-brand-row">
            <strong class="sidebar-brand">Feather <span style={{ color: 'var(--accent)', 'font-size': '12px' }}>v3</span></strong>
            <div style={{ display: 'flex', position: 'relative', 'flex-shrink': '0' }}>
              <button class="btn btn-primary" style={{ padding: '6px 10px' }} disabled={props.creating} onClick={() => { props.onNewChat(); props.onClose() }}>
                {props.creating ? 'Starting…' : '+ Chat'}
              </button>
              <button class="btn btn-primary" aria-label="Choose agent" disabled={props.creating}
                style={{ 'margin-left': '2px', padding: '6px 8px' }}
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
            <button
              type="button"
              class="btn btn-ghost btn-icon sidebar-collapse-btn"
              aria-label="Collapse sidebar"
              title="Collapse sidebar (⌘B)"
              data-testid="sidebar-collapse-btn"
              onClick={() => (props.onCollapse ? props.onCollapse() : props.onClose())}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2" />
                <path d="M5.75 2.5v11" />
                <path d="M11 6l-2 2 2 2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>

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
                    <button class="chat-row" style={{ flex: '1', opacity: '0.75' }} onClick={() => openChat(s)}>
                      <div class="chat-row-top">
                        <span class="chat-row-title">{s.title}</span>
                        <span class={`badge badge-${s.agent}`}>{s.agent}</span>
                      </div>
                    </button>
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
      </aside>
    </>
  )
}
