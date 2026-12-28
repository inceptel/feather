import { ModelLabel } from '../components/ModelLabel'
import { ChatLink } from '../components/ChatLink'
import { createEffect, createMemo, createSignal, For, Show, onCleanup, onMount } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { Clock, FolderOpen, Layers, MessagesSquare, Radio, PanelsTopLeft, Pin, Search, SearchX, SquarePen, X } from 'lucide-solid'
import { draftKey } from '../lib/typeAhead'
import { fetchSessions, type SessionItem } from '../api'
import { FeatherMark } from '../components/FeatherMark'
import { Count } from '../components/Icon'
import { glide } from '../lib/glide'
import { ChatGlyph } from './ChatGlyph'
import { Empty, FileGlyph, Round, Warning } from './controls'
import { agentName, dayGroup, filterText, INITIAL_PAGE_SIZE, localMatch, relevant, shortTime, titleFor, type Filter } from './library'
import type { Desk, Directory } from './state'

const FILTER_ICONS = { Recent: Clock, Live: Radio, Pinned: Pin, All: Layers }

function hasDraft(id: string) {
  try { return !!localStorage.getItem(draftKey(id)) }
  catch (error) { console.warn('[library] drafts unavailable', error); return false }
}

export function createLibrary() {
  const [query, setQuery] = createSignal('')
  const [filter, setFilter] = createSignal<Filter>('Recent')
  const [archive, setArchive] = createSignal(false)
  const [limit, setLimit] = createSignal(INITIAL_PAGE_SIZE)
  return { query, setQuery, filter, setFilter, archive, setArchive, limit, setLimit, scroll: 0 }
}

export function Library(props: {
  desk: Desk
  directory: Directory
  model: ReturnType<typeof createLibrary>
  focus: boolean
  start: () => void
  find: (id: string, search: string, messageId?: string) => void
}) {
  const { desk, directory: dir, model: m } = props
  const [hits, setHits] = createSignal<SessionItem[]>([])
  const [searching, setSearching] = createSignal(false)
  const [searchError, setSearchError] = createSignal(false)
  const q = createMemo(() => m.query().trim())
  const archive = () => m.archive()
  const groups = createMemo(() => new Map(desk.ws().groups.map(g => [g.id,g])))
  const all = createMemo(() => dir.sessions().filter(s => !!s.archived === archive()))
  const pinned = createMemo(() => all().filter(s => dir.pinned(s.id)))
  const recent = createMemo(() => desk.ws().recent.map(id => dir.get(id)).filter((s): s is SessionItem => !!s && !s.archived))
  const resume = createMemo(() => !archive() && !q() && m.filter() === 'Recent' ? recent().slice(0, 2) : [])
  const showError = () => dir.error() || (m.filter() === 'Pinned' ? dir.pinsError() : '')
  let scroller!: HTMLDivElement, search!: HTMLInputElement
  function reset() { m.setLimit(INITIAL_PAGE_SIZE); scroller.scrollTop = m.scroll = 0 }
  function change(text: string) { m.setQuery(text); reset() }
  onMount(() => {
    if (props.focus) search.focus()
    else if (m.scroll) scroller.scrollTop = m.scroll
  })
  createEffect(() => {
    if (m.scroll && all().length) queueMicrotask(() => { if (scroller.isConnected && m.scroll) scroller.scrollTop = m.scroll })
  })
  createEffect(() => {
    const text = q(), includeArchived = archive()
    setHits([])
    setSearchError(false)
    setSearching(text.length >= 2)
    if (text.length < 2) return
    const ac = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetchSessions(text, 1000, { includeArchived, signal: ac.signal })
        if (!Array.isArray(res.sessions)) throw new Error('Invalid search response')
        if (!ac.signal.aborted) setHits(res.sessions.filter(s => !!s.archived === includeArchived))
      } catch (e) {
        if (!ac.signal.aborted) { console.warn('[search] failed', e); setSearchError(true) }
      } finally { if (!ac.signal.aborted) setSearching(false) }
    }, 270)
    onCleanup(() => { clearTimeout(timer); ac.abort() })
  })
  const localMatches = createMemo(() => {
    if (!q()) return []
    const words = filterText(q()).split(' ').filter(Boolean)
    const candidates = words.length ? all().filter(s => {
      const tabs = groups().get(s.id)?.tabs || []
      return localMatch(s, words, tabs.map(t => t.title))
    }) : []
    const text = filterText(q())
    const score = (s: SessionItem) => {
      const t = filterText(titleFor(s))
      return (t === text ? 7 : t.startsWith(text) ? 5 : t.includes(text) ? 3 : 0) + +dir.pinned(s.id)
    }
    return candidates.sort((a,b) => score(b) - score(a))
  })
  const messageHits = createMemo(() => {
    if (!q()) return []
    const ids = new Set(localMatches().map(s => s.id))
    return hits().filter(s => !ids.has(s.id))
  })
  const matches = createMemo(() => [...localMatches(), ...messageHits()])
  const list = createMemo(() => {
    if (q()) return matches()
    if (archive() || m.filter() === 'All') return all()
    if (m.filter() === 'Live') return dir.live()
    if (m.filter() === 'Pinned') return pinned()
    const skip = new Set(resume().map(s => s.id))
    const keep = new Set(recent().map(s => s.id))
    return all().filter(s => !skip.has(s.id) && (relevant(s) || keep.has(s.id) || dir.pinned(s.id)))
  })
  function title() {
    if (q()) return searching() ? 'Searching messages…' : matches().length + (matches().length === 1 ? ' result' : ' results')
    if (archive()) return 'Archived chats'
    if (m.filter() === 'Live') return 'Open terminals'
    return m.filter() === 'Pinned' ? 'Pinned chats' : ''
  }
  function row(s: SessionItem, shortcut = false) {
    const name = titleFor(s)
    const draft = hasDraft(s.id)
    const tabs = () => groups().get(s.id)?.tabs || []
    const lastTab = () => tabs().find(t => t.id === groups().get(s.id)?.lastTab) || tabs().at(-1)
    const project = s.cwd?.split('/').filter(Boolean).at(-1)
    const seen = () => desk.ws().seen[s.id]
    const open = () => s.match?.snippet?.length && q() ? props.find(s.id, q(), s.match.messageId || undefined) : desk.chat(s.id)
    return <article class="library-item">
      <ChatLink chatId={s.id} open={open} class="hit-row">
        <ChatGlyph icon={dir.icons.icon(s.id,name)} agent={s.agent} live={s.hasTmux || s.isActive} />
        <span class="hit-body">
          <span class="hit-title">
            <Show when={dir.pinned(s.id)}><Pin class="mint" size={13} aria-label="Pinned" /></Show>
            <strong>{name}</strong>
          </span>
          <Show when={s.match?.snippet?.length && q()} fallback={
            <small>
              <Show when={draft}><b class="sand">Draft</b><i /></Show>
              {agentName(s.agent)}
              <Show when={tabs().length}><i /><PanelsTopLeft size={13} />{tabs().length} {tabs().length === 1 ? 'tab' : 'tabs'}</Show>
              <Show when={!tabs().length && s.hasFrontPage}><i />Front page</Show>
              <Show when={!tabs().length && !s.hasFrontPage && project && !/^(?:new-chat-|user$)/.test(project!)}>
                <i /><FolderOpen size={13} /><span>{project}</span>
              </Show>
              <Show when={(s.hasTmux || s.isActive) && !(draft && tabs().length)}><i /><span class="mint">Live</span></Show>
              <Show when={(s.hasTmux || s.isActive) && dir.modelFor(s.id)}>{info=>
                <ModelLabel info={info()}/>
              }</Show>
            </small>
          }>
            <span class="excerpt"><For each={s.match?.snippet}>{part => part.match ? <mark>{part.text}</mark> : part.text}</For></span>
          </Show>
        </span>
        <span class="age">{shortTime(s.updatedAt, dir.clock())}
          <Show when={seen() && Date.parse(s.updatedAt) > seen()}><i aria-label="Updated" /></Show>
        </span>
      </ChatLink>
      <Show when={shortcut && lastTab()}>{t => (
        <button class="continue-tab" onClick={() => desk.selectTab(s.id, t().id)}>
          <FileGlyph resource={t()} /><span>{t().title}</span>
        </button>
      )}</Show>
    </article>
  }

  return <>
    <header class="library-head">
      <div class="brand">
        <FeatherMark size={34}/><h1>Feather</h1>
        <button type="button" class="new-pill" aria-label="New chat" onClick={props.start}><SquarePen size={17}/><span>New</span></button>
      </div>
      <label class="find-field"><Search size={20} />
        <input ref={search} type="search" aria-label="Search chats and messages" enterkeyhint="search"
          placeholder="Search chats and messages" value={m.query()} spellcheck={false} autocapitalize="off"
          onKeyDown={e => { if (e.key === 'Enter') search.blur(); if (e.key === 'Escape') change('') }}
          onInput={e => change(e.currentTarget.value)} />
        <Show when={m.query()}><Round label="Clear search" press={() => { change(''); search.focus() }}><X size={18} /></Round></Show>
      </label>
      <Show when={!archive() && !q()}>
        <nav class="filters" aria-label="Filter chats" ref={el => glide(() => el, 'button[aria-pressed=true]')}>
          <For each={['Recent','Live','Pinned','All'] as Filter[]}>{f =>
            <button aria-pressed={m.filter() === f} onClick={() => { m.setFilter(f); reset() }}>
              <Dynamic component={FILTER_ICONS[f]} size={16}/>{f}<Show when={f === 'Live' && dir.live().length}><Count n={dir.live().length}/></Show>
              <Show when={f === 'All' && all().length}><Count n={all().length} max={999}/></Show>
            </button>
          }</For>
        </nav>
      </Show>
      <Show when={archive()}><button class="text-btn" onClick={() => { m.setArchive(false); reset() }}>Back to current chats</button></Show>
    </header>
    <div class="scroll library-rows" ref={scroller} onScroll={() => { m.scroll = scroller.scrollTop }}>
      <Show when={showError()}><Warning text={showError()} retry={dir.reload} login={!!dir.error()} /></Show>
      <Show when={searchError()}><p class="caption">Message search unavailable. Showing local matches.</p></Show>
      <Show when={resume().length}>
        <h2 class="section-label">Continue</h2>
        <div class="recent-card"><For each={resume()}>{s => row(s, true)}</For></div>
      </Show>
      <Show when={q()} fallback={
        <>
          <Show when={title()}><h2 class="section-label" aria-live="polite">{title()}</h2></Show>
          <For each={list().slice(0,m.limit())}>{(s,i) =>
            <>
              <Show when={!title() && (i() === 0 || dayGroup(list()[i()-1]?.updatedAt) !== dayGroup(s.updatedAt))}>
                <h2 class="section-label">{dayGroup(s.updatedAt)}</h2>
              </Show>
              {row(s)}
            </>
          }</For>
        </>
      }>
        <Show when={searching()}><h2 class="section-label" aria-live="polite">Searching messages…</h2></Show>
        <Show when={localMatches().length}>
          <h2 class="section-label" aria-live="polite">Chats · {localMatches().length}</h2>
          <For each={localMatches().slice(0, m.limit())}>{s => row(s)}</For>
        </Show>
        <Show when={messageHits().length && localMatches().length < m.limit()}>
          <h2 class="section-label" aria-live="polite">Messages · {messageHits().length}</h2>
          <For each={messageHits().slice(0, Math.max(0, m.limit() - localMatches().length))}>{s => row(s)}</For>
        </Show>
      </Show>
      <Show when={list().length > m.limit()}>
        <button class="load-more" onClick={() => m.setLimit(l => l + 75)}>Show more chats</button>
      </Show>
      <Show when={!list().length && !resume().length && !searching() && !showError()}>
        <Empty icon={q() ? <SearchX/> : <MessagesSquare/>}
          title={dir.pending() ? 'Loading chats…' : q() ? 'No matching chats' : m.filter() === 'Pinned' && !archive() ? 'No pins yet' : 'No chats here'}>
          {dir.pending() ? '' : q() ? 'Try another name, phrase or project.' : m.filter() === 'Pinned' && !archive() ? 'Open a chat and choose Pin chat from its menu.' : ''}
        </Empty>
      </Show>
    </div>
  </>
}
