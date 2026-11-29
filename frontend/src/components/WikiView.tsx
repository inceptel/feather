import { For, Show, createEffect, createSignal } from 'solid-js'
import { consolidateMemory, fetchWikiHistory, fetchWikiList, fetchWikiPage, saveWikiPage, searchWiki } from '../api'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'

export function WikiView(props: { initialPage?: string }) {
  const [pages, setPages] = createSignal<Array<{ page: string; title: string; updatedAt: string }>>([])
  const [selected, setSelected] = createSignal(props.initialPage || 'Home.md')
  const [content, setContent] = createSignal('')
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [hits, setHits] = createSignal<Array<{ page: string; title: string; snippet: Array<{ text: string; match: boolean }> }>>([])
  const [commits, setCommits] = createSignal<Array<{ hash: string; at: string; subject: string }>>([])
  const [showHistory, setShowHistory] = createSignal(false)
  const [memBusy, setMemBusy] = createSignal(false)
  const [memMsg, setMemMsg] = createSignal('')
  let bodyRef: HTMLDivElement | undefined

  createEffect(() => {
    content(); editing()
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
    setSelected(page)
    setEditing(false)
    try {
      const res = await fetchWikiPage(page)
      setContent(res.content)
      setDraft(res.content)
      const hist = await fetchWikiHistory(page)
      setCommits(hist.commits)
    } catch { setContent('*Page not found.*') }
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

  function onLinkClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null
    if (!a) return
    const href = a.getAttribute('href') || ''
    if (href.endsWith('.md') && !href.startsWith('http')) {
      e.preventDefault()
      void openPage(decodeURIComponent(href.replace(/^\.?\//, '')))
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
          <button class="btn" onClick={() => setShowHistory(!showHistory())}>History ({commits().length})</button>
          <button class="btn btn-primary" onClick={() => editing() ? void save() : setEditing(true)}>{editing() ? 'Save' : 'Edit'}</button>
          <Show when={editing()}><button class="btn" onClick={() => setEditing(false)}>Cancel</button></Show>
        </div>

        <Show when={memMsg()}><div style={{ 'font-size': '12px', color: 'var(--accent)' }}>{memMsg()}</div></Show>

        <Show when={hits().length > 0}>
          <div class="card">
            <strong>Search matches ({hits().length})</strong>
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
          <Show when={!editing()} fallback={
            <textarea class="composer-textarea" style={{ 'min-height': '60vh', 'font-family': 'var(--mono)', 'font-size': '13px' }}
              value={draft()} onInput={e => setDraft(e.currentTarget.value)} />
          }>
            <div ref={bodyRef} class="markdown" onClick={onLinkClick} innerHTML={renderMarkdown(content())} />
          </Show>
        </div>
      </div>
    </div>
  )
}
