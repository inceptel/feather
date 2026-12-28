import { For, Show, createEffect, createSignal } from 'solid-js'
import { Count, Icon } from './Icon'
import { consolidateMemory, deleteWikiPage, fetchWikiHistory, fetchWikiList, fetchWikiPage, saveWikiPage, searchWiki } from '../api'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'

const PROTECTED_PAGES = new Set(['Home.md', 'MEMORY.md', 'memory_summary.md', 'PREFS.md'])

function wikiAge(iso?: string): string {
  if (!iso) return ''
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000)
  if (d < 1) return 'today'
  if (d === 1) return '1 day ago'
  return `${d} days ago`
}

export function WikiView(props: { initialPage?: string; confirm?: (title: string, msg?: string) => Promise<boolean> }) {
  const [pages, setPages] = createSignal<Array<{ page: string; title: string; updatedAt: string; stale?: boolean }>>([])
  const [selected, setSelected] = createSignal(props.initialPage || 'Home.md')
  const [content, setContent] = createSignal('')
  const [pageMeta, setPageMeta] = createSignal<{ updatedAt?: string; stale?: boolean }>({})
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [hits, setHits] = createSignal<Array<{ page: string; title: string; snippet: Array<{ text: string; match: boolean }> }>>([])
  const [commits, setCommits] = createSignal<Array<{ hash: string; at: string; subject: string }>>([])
  const [historyLoaded, setHistoryLoaded] = createSignal(false)
  const [notFound, setNotFound] = createSignal(false)
  const [showHistory, setShowHistory] = createSignal(false)
  const [memBusy, setMemBusy] = createSignal(false)
  const [memMsg, setMemMsg] = createSignal('')
  let bodyRef: HTMLDivElement | undefined
  let pageGen = 0

  createEffect(() => {
    if (editing() || renderMarkdown(content()) === undefined) return
    queueMicrotask(() => { if (bodyRef) enhanceMarkdownDom(bodyRef) })
  })

  async function runMemory() {
    if (memBusy()) return
    setMemBusy(true); setMemMsg('')
    try {
      const r = await consolidateMemory(true)
      setMemMsg(r.consolidated ? `Consolidated ${r.rawCount || 0} memories (${r.extractedCount || 0} new)` : 'Memory up to date')
      await loadList()
      if (r.consolidated) await openPage('MEMORY.md')
    } catch (e: any) {
      setMemMsg(e?.message || 'Memory consolidation failed')
    } finally { setMemBusy(false) }
  }

  async function loadList() {
    const res = await fetchWikiList()
    setPages(res.pages)
  }

  async function openPage(page: string) {
    const myGen = ++pageGen
    setSelected(page)
    setEditing(false)
    setNotFound(false)
    setHistoryLoaded(false)
    setCommits([])
    try {
      const res = await fetchWikiPage(page)
      if (myGen !== pageGen) return
      setContent(res.content)
      setDraft(res.content)
      setPageMeta({ updatedAt: res.updatedAt, stale: res.stale })
      const hist = await fetchWikiHistory(page)
      if (myGen !== pageGen) return
      setCommits(hist.commits)
      setHistoryLoaded(true)
    } catch {
      if (myGen === pageGen) {
        setNotFound(true)
        setContent('*Page not found.*')
        setDraft('')
        setPageMeta({})
        setCommits([])
        setHistoryLoaded(true)
      }
    }
  }

  createEffect(() => { void loadList(); void openPage(props.initialPage || 'Home.md') })

  let searchTimer: any
  function onQuery(q: string) {
    setQuery(q)
    clearTimeout(searchTimer)
    if (!q.trim()) { setHits([]); return }
    searchTimer = setTimeout(async () => {
      const res = await searchWiki(q)
      setHits(res.results)
    }, 150)
  }

  async function save() {
    await saveWikiPage(selected(), draft())
    setContent(draft())
    setEditing(false)
    await loadList()
  }

  async function removeCurrent() {
    const page = selected()
    if (PROTECTED_PAGES.has(page)) return
    const ok = props.confirm
      ? await props.confirm(`Delete "${page}"?`, 'Removes the page from ~/wiki and commits the deletion to git (recoverable from git history).')
      : false
    if (!ok) return
    try {
      await deleteWikiPage(page)
      setMemMsg(`Deleted ${page}`)
      await loadList()
      await openPage('Home.md')
    } catch (e: any) {
      setMemMsg(e?.message || `Failed to delete ${page}`)
    }
  }

  function resolveWikiHref(a: HTMLAnchorElement): string | null {
    const localFile = a.getAttribute('data-local-file')
    if (localFile && localFile.endsWith('.md') && !localFile.startsWith('/')) {
      return localFile.replace(/^\.?\//, '')
    }
    const href = a.getAttribute('href') || ''
    if (!href || href.startsWith('http://') || href.startsWith('https://')) return null
    try {
      const u = new URL(href, window.location.origin)
      if (u.pathname.endsWith('/api/file')) {
        const p = u.searchParams.get('path') || ''
        if (p.endsWith('.md') && !p.startsWith('/')) return p.replace(/^\.?\//, '')
      }
    } catch {}
    if (href.endsWith('.md')) return decodeURIComponent(href.replace(/^\.?\//, ''))
    return null
  }

  function onLinkClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null
    if (!a) return
    const targetPage = resolveWikiHref(a)
    if (targetPage) {
      e.preventDefault()
      void openPage(targetPage)
    }
  }

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap', 'align-items': 'center' }}>
          <input class="search-input" style={{ flex: '1', 'min-width': '180px' }} placeholder="Search ~/wiki…" value={query()} onInput={e => onQuery(e.currentTarget.value)} />
          <select class="search-input" style={{ width: '220px' }} value={selected()} onChange={e => void openPage(e.currentTarget.value)}>
            <For each={pages()}>{(p) => <option value={p.page}>{p.title} ({p.page})</option>}</For>
          </select>
          <button class="btn" disabled={memBusy()} onClick={() => void runMemory()}>
            {memBusy() ? 'Consolidating…' : 'Consolidate memory'}
          </button>
          <button class="btn" disabled={notFound()} onClick={() => setShowHistory(!showHistory())}>
            History <Show when={historyLoaded()}><Count n={commits().length}/></Show>
          </button>
          <button class="btn btn-primary" disabled={notFound()} onClick={() => editing() ? void save() : setEditing(true)}>{editing() ? 'Save' : 'Edit'}</button>
          <Show when={editing()}><button class="btn" onClick={() => setEditing(false)}>Cancel</button></Show>
          <Show when={!editing() && !notFound() && !PROTECTED_PAGES.has(selected())}>
            <button class="btn btn-danger" onClick={() => void removeCurrent()}><Icon name="trash" size={15}/>Delete</button>
          </Show>
        </div>

        <Show when={memMsg()}><div style={{ 'font-size': '12px', color: 'var(--accent)' }}>{memMsg()}</div></Show>
        <Show when={pageMeta().stale}>
          <div class="card" style={{ padding: '8px 12px', 'border-color': 'rgba(240,180,76,0.45)', color: 'var(--warn)', 'font-size': '12.5px' }}>
            Stale wiki page — last updated {wikiAge(pageMeta().updatedAt)}. Consider refreshing or archiving.
          </div>
        </Show>

        <Show when={hits().length > 0}>
          <div class="card">
            <strong class="with-count">Search matches <Count n={hits().length}/></strong>
            <For each={hits()}>{(h) => (
              <button class="chat-row" style={{ padding: '8px' }} onClick={() => { setQuery(''); setHits([]); void openPage(h.page) }}>
                <strong style={{ 'font-size': '13px' }}>{h.title} <span style={{ color: 'var(--text-muted)', 'font-weight': '400' }}>({h.page})</span></strong>
                <div class="chat-row-snippet"><For each={h.snippet}>{(p) => p.match ? <mark>{p.text}</mark> : p.text}</For></div>
              </button>
            )}</For>
          </div>
        </Show>

        <Show when={showHistory() && commits().length > 0}>
          <div class="card">
            <strong>Git history — {selected()}</strong>
            <For each={commits()}>{(c) => (
              <div style={{ 'font-size': '12px', color: 'var(--text-secondary)', display: 'flex', gap: '8px' }}>
                <code style={{ color: 'var(--accent)' }}>{c.hash}</code>
                <span style={{ flex: '1' }}>{c.subject}</span>
                <span style={{ color: 'var(--text-muted)' }}>{c.at.slice(0, 16).replace('T', ' ')}</span>
              </div>
            )}</For>
          </div>
        </Show>

        <div class="card">
          <Show when={!notFound()} fallback={
            <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '12px', 'flex-wrap': 'wrap' }}>
              <span style={{ color: 'var(--text-muted)' }}>Wiki page <code>{selected()}</code> was not found.</span>
              <button class="btn" onClick={() => void openPage('Home.md')}>Back to Home.md</button>
            </div>
          }>
            <Show when={!editing()} fallback={
              <textarea class="composer-textarea" style={{ 'min-height': '60vh', 'font-family': 'var(--mono)', 'font-size': '13px' }}
                value={draft()} onInput={e => setDraft(e.currentTarget.value)} />
            }>
              <div ref={bodyRef} class="markdown" onClick={onLinkClick} innerHTML={renderMarkdown(content())} />
            </Show>
          </Show>
        </div>
      </div>
    </div>
  )
}
