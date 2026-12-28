import { For, Show, createMemo, createSignal, type JSX } from 'solid-js'
import { COLLAPSED_SECTIONS_KEY, readStringSetPref, toggleInSet, writeStringSetPref } from '../lib/sidebarPrefs'
import { glide } from '../lib/glide'
import type { AgentInfo, ChatModel, PinMeta, QuickLink, SessionItem } from '../api'
import { ChatLink } from './ChatLink'
import { FeatherMark } from './FeatherMark'
import { Fold } from './Fold'
import { Count, Icon } from './Icon'
import { NewChatButton } from './NewChatButton'
import { SidebarChatRow } from './SidebarChatRow'
import { Bell } from 'lucide-solid'
import { ChatHelpers } from '../replies/ChatHelpers'
import { KeyboardBumpControl } from './KeyboardBumpControl'
import { PhoneAlerts } from './PhoneAlerts'
import { SettingsDialog } from './SettingsDialog'
import { SidebarNav } from './SidebarNav'

export type RouteView =
  | { kind: 'inbox' }
  | { kind: 'brief' }
  | { kind: 'chat'; id: string; tab?: 'chat' | 'page' | 'diff' | 'sidecar' | 'terminal' }
  | { kind: 'wiki'; page?: string }
  | { kind: 'files'; dir?: string }
  | { kind: 'scheduler' }
  | { kind: 'costs' }
  | { kind: 'shell' }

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
  onCollapse?: () => void
  route: RouteView
  onNavigate: (r: RouteView) => void
  agents: AgentInfo[]
  onOpenAgentMenu: () => void
  sessions: SessionItem[]
  pins: Record<string, PinMeta>
  quickLinks?: QuickLink[]
  inboxUnread: number
  searchQuery: string
  searching?: boolean
  onSearch: (q: string) => void
  showArchived: boolean
  onToggleArchived: () => void
  onRestoreChat: (id: string) => void
  onNewChat: (agent?: string) => void
  creating: boolean
  startFailed: boolean
  onAddQuickLink: () => void
  onRemoveQuickLink: (index: number) => void
  onFonts: () => void
}) {
  const [settings, setSettings] = createSignal<'Phone alerts' | 'Settings'>()
  const [subTab, setSubTab] = createSignal<'chats' | 'links'>('chats')
  const [collapsedSections, setCollapsedSections] = createSignal<Set<string>>(readStringSetPref(COLLAPSED_SECTIONS_KEY))
  const linksOpen = () => !!props.quickLinks?.length && subTab() === 'links'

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

  const frontFirst = (s: SessionItem) => !!(props.pins[s.id]?.openPage && s.hasFrontPage)
  function go(view: RouteView) {
    props.onNavigate(view)
    props.onClose()
  }
  const openChat = (s: SessionItem) => go({ kind: 'chat', id: s.id, tab: frontFirst(s) ? 'page' : 'chat' })
  const row = (s: SessionItem) => <SidebarChatRow chat={s} active={props.route.kind === 'chat' && props.route.id === s.id} frontFirst={frontFirst(s)} model={props.modelFor(s.id)}
    onOpen={() => openChat(s)} onOpenSidecar={() => go({ kind: 'chat', id: s.id, tab: 'sidecar' })}/>
  const section = (label: string, count: () => number, rows: () => JSX.Element) => <>
    <button type="button" class="section-toggle" aria-expanded={!isSectionCollapsed(label)} onClick={() => toggleSection(label)}>
      <span><Icon name="chevron-down" size={14} class="turn"/>{label}</span>
      <Count n={count()} max={999}/>
    </button>
    <Fold open={!isSectionCollapsed(label)}>{rows()}</Fold>
  </>

  return (
    <>
      <div class={`sidebar-backdrop ${props.open ? 'open' : ''}`} onClick={props.onClose} />
      <aside class={`sidebar ${props.open ? 'open' : ''} ${props.desktopCollapsed ? 'collapsed' : ''}`} data-testid="sidebar">
        <div class="sidebar-head">
          <div class="sidebar-brand-row">
            <span class="sidebar-brand"><FeatherMark size={30}/><strong>Feather</strong></span>
            <NewChatButton agents={props.agents} creating={props.creating} onOpen={props.onOpenAgentMenu} onPick={id => { props.onNewChat(id); props.onClose() }}/>
            <button
              type="button"
              class="btn btn-ghost btn-icon sidebar-collapse-btn"
              aria-label="Collapse sidebar"
              title="Collapse sidebar (Command B)"
              data-testid="sidebar-collapse-btn"
              onClick={() => (props.onCollapse ? props.onCollapse() : props.onClose())}
            >
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="3" />
                <path d="M5.75 2.5v11" />
                <path d="M11 6l-2 2 2 2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>

          <Show when={props.startFailed}>
            <span role="alert">Couldn’t open the chat. Pick the same agent to retry.</span>
          </Show>
          <SidebarNav route={props.route} unread={props.inboxUnread} go={go}/>

          <Show when={props.quickLinks?.length}>{count =>
            <div class="sidebar-tabs" ref={el => glide(() => el, '.pill.active')}>
              <button class={`pill ${subTab() === 'chats' ? 'active' : ''}`} onClick={() => setSubTab('chats')}>Chats</button>
              <button class={`pill ${subTab() === 'links' ? 'active' : ''}`} onClick={() => setSubTab('links')}>Proxy Links <Count n={count()}/></button>
            </div>
          }</Show>
        </div>

        <Show when={!linksOpen()}>
          <div class="sidebar-search">
            <Icon name="search"/>
            <input class="search-input" placeholder="Search all chats…" value={props.searchQuery}
              onInput={e => props.onSearch(e.currentTarget.value)}
              onKeyDown={e => { if (e.key === 'Escape') props.onSearch('') }} />
            <Show when={props.searchQuery}>
              <button type="button" class="search-clear-btn" aria-label="Clear search" onClick={() => props.onSearch('')}><Icon name="close"/></button>
            </Show>
          </div>
          <div class="sidebar-scroll">
            <Show when={!props.searchQuery.trim() && pinnedList().length > 0}>
              {section('Pinned', () => pinnedList().length, () => <For each={pinnedList()}>{row}</For>)}
            </Show>

            <For each={groupedUnpinned()} fallback={<p class="sidebar-empty">No chats found.</p>}>{grp => (
              <Show when={!props.searchQuery.trim()} fallback={<><div class="section-label">{grp.label}</div><For each={grp.items}>{row}</For></>}>
                {section(grp.label, () => grp.items.length, () => <For each={grp.items}>{row}</For>)}
              </Show>
            )}</For>

            <div class="sidebar-archive">
              <button class="btn btn-ghost" onClick={props.onToggleArchived}>
                <Icon name="archive" size={15}/>{props.showArchived ? 'Hide archived chats' : 'Show archived chats'}
              </button>
              <Show when={props.showArchived}>
                <For each={archivedList()} fallback={<div class="sidebar-empty">No archived chats.</div>}>{(s) => (
                  <div class="archived-row">
                    <ChatLink chatId={s.id} class="chat-row" open={() => openChat(s)}>
                      <div class="chat-row-top">
                        <span class="chat-row-title">{s.title}</span>
                        <span class={`badge badge-${s.agent}`}>{s.agent}</span>
                      </div>
                    </ChatLink>
                    <button class="btn" onClick={() => props.onRestoreChat(s.id)}>Restore</button>
                  </div>
                )}</For>
              </Show>
            </div>
          </div>
        </Show>

        <Show when={linksOpen()}>
          <div class="sidebar-scroll sidebar-links">
            <button class="btn btn-primary" onClick={props.onAddQuickLink}><Icon name="plus"/>Add proxy or quick link</button>
            <For each={props.quickLinks}>{(link, i) => (
              <div class="sidebar-link">
                <a class="btn" href={link.url} target={link.url.startsWith('/') ? '_self' : '_blank'} rel="noopener">
                  <span>{link.label}</span>
                  <small>{link.url.length > 26 ? `${link.url.slice(0, 26)}…` : link.url}</small>
                </a>
                <button class="btn btn-ghost btn-icon" aria-label={`Remove ${link.label}`} onClick={() => props.onRemoveQuickLink(i())}><Icon name="close"/></button>
              </div>
            )}</For>
          </div>
        </Show>
        <div class="layout-access">
          <button class="btn" onClick={() => setSettings('Phone alerts')}><Bell size={16}/>Phone alerts</button>
          <button class="btn" onClick={() => setSettings('Settings')}><Icon name="settings"/>Settings</button>
          <a class="btn phone-link" href={'?layout=mobile' + (props.route.kind === 'chat' ? '#' + props.route.id : '')}><Icon name="phone"/>Phone layout</a>
          <button type="button" class="btn" onClick={props.onFonts}><Icon name="font"/>Font</button>
        </div>
      </aside>
      <Show when={settings()}>{title =>
        <SettingsDialog title={title()} dismiss={() => setSettings(undefined)}>
          <Show when={title() === 'Phone alerts'} fallback={<>
            <KeyboardBumpControl/>
            <ChatHelpers/>
            <Show when={props.quickLinks?.length === 0}>
              <button class="overflow-item" onClick={() => { setSettings(undefined); props.onAddQuickLink() }}>
                <Icon name="plus"/>Add proxy or quick link
              </button>
            </Show>
          </>}>
            <PhoneAlerts/>
          </Show>
        </SettingsDialog>
      }</Show>
    </>
  )
}
