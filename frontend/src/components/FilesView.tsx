import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { Count, Icon } from './Icon'
import { deleteFile, fetchDiff, fetchFiles, type ChatMessage } from '../api'
import { fileKind, pageUrl } from '../lib/path'
import { extractFilePath } from '../lib/tools'

export { FilePreviewDrawer } from './FilePreview'

const SORT_KEY = 'feather3-files-sort'

function extractReferencedFiles(messages: ChatMessage[] = []): Array<{ path: string; actions: string[] }> {
  const map = new Map<string, Set<string>>()
  for (const m of messages) {
    for (const b of m.content || []) {
      if (b.type !== 'tool_use') continue
      const p = extractFilePath(b.input || {})
      if (!p || (!p.startsWith('/') && !p.startsWith('~/'))) continue
      const set = map.get(p) || new Set<string>()
      set.add(b.name || 'tool')
      map.set(p, set)
    }
  }
  return [...map.entries()].map(([p, set]) => ({ path: p, actions: [...set] }))
}

export function FilesView(props: {
  initialDir?: string
  messages?: ChatMessage[]
  onOpenFile: (path: string) => void
  confirm?: (title: string, msg?: string) => Promise<boolean>
}) {
  const [dir, setDir] = createSignal(props.initialDir || '')
  const [parent, setParent] = createSignal('')
  const [entries, setEntries] = createSignal<Array<{ name: string; path: string; type: 'dir' | 'file'; size: number; mtime: number }>>([])
  const [sortBy, setSortBy] = createSignal<'mtime' | 'name'>((localStorage.getItem(SORT_KEY) as 'mtime' | 'name') || 'mtime')
  const [showHidden, setShowHidden] = createSignal(false)
  const [tab, setTab] = createSignal<'browse' | 'referenced'>('browse')
  const [loaded, setLoaded] = createSignal(false)
  const [error, setError] = createSignal('')

  const referenced = createMemo(() => extractReferencedFiles(props.messages))

  async function load(target?: string, hidden = showHidden()) {
    setError('')
    try {
      const res = await fetchFiles(target, hidden)
      setDir(res.dir)
      setParent(res.parent)
      setEntries(res.entries)
    } catch (e: any) {
      setError(e?.message || 'Could not list folder')
    } finally {
      setLoaded(true)
    }
  }

  createEffect(() => { void load(props.initialDir || undefined, showHidden()) })

  function toggleSort() {
    const next = sortBy() === 'mtime' ? 'name' : 'mtime'
    setSortBy(next)
    try { localStorage.setItem(SORT_KEY, next) } catch {}
  }

  function openEntry(entryPath: string) {
    if (fileKind(entryPath) === 'html') {
      window.open(pageUrl(entryPath), '_blank', 'noopener')
      return
    }
    props.onOpenFile(entryPath)
  }

  async function handleDelete(e: MouseEvent, entry: { name: string; path: string; type: 'dir' | 'file' }) {
    e.stopPropagation()
    if (props.confirm && !(await props.confirm(`Delete ${entry.name}?`, `Permanently removes ${entry.path}`))) return
    try {
      await deleteFile(entry.path)
      await load(dir())
    } catch (err: any) { setError(err?.message || 'Delete failed') }
  }

  const breadcrumbs = createMemo(() => {
    const d = dir()
    if (!d) return []
    const parts = d.split('/').filter(Boolean)
    return parts.map((name, i) => ({ name, path: '/' + parts.slice(0, i + 1).join('/') }))
  })

  const sorted = () => [...entries()].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    return sortBy() === 'mtime' ? b.mtime - a.mtime : a.name.localeCompare(b.name)
  })

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'flex-wrap': 'wrap' }}>
          <Show when={referenced().length > 0}>
            <button class={`pill ${tab() === 'browse' ? 'active' : ''}`} onClick={() => setTab('browse')}>All files</button>
            <button class={`pill ${tab() === 'referenced' ? 'active' : ''}`} onClick={() => setTab('referenced')}>Referenced <Count n={referenced().length}/></button>
          </Show>
          <Show when={tab() === 'browse'}>
            <button class="btn" onClick={() => void load(parent())}><Icon name="up" size={15}/>Up</button>
            <div class="breadcrumbs" style={{ flex: '1', 'min-width': '160px' }}>
              <button class="crumb" onClick={() => void load('/')}>/</button>
              <For each={breadcrumbs()}>{(c) => (
                <>
                  <span class="muted">/</span>
                  <button class="crumb" onClick={() => void load(c.path)}>{c.name}</button>
                </>
              )}</For>
            </div>
            <button class={`pill ${showHidden() ? 'active' : ''}`} onClick={() => setShowHidden(v => !v)}>Show hidden</button>
            <button class="btn" onClick={toggleSort}>Sort: {sortBy() === 'mtime' ? 'Modified' : 'Name'}</button>
          </Show>
        </div>

        <Show when={error()}>
          <div class="card" style={{ color: 'var(--danger)', display: 'flex', 'flex-direction': 'row', 'align-items': 'center', 'justify-content': 'space-between', gap: '8px' }}>
            <span>{error()}</span>
            <button class="btn" onClick={() => void load(dir() || props.initialDir || undefined)}>Retry</button>
          </div>
        </Show>

        <Show when={tab() === 'referenced'}>
          <div class="card" style={{ padding: '6px' }}>
            <For each={referenced()}>{(r) => (
              <button class="chat-row" onClick={() => openEntry(r.path)}>
                <div class="chat-row-top">
                  <Icon name="file" size={17} class="file-icon"/>
                  <span class="chat-row-title">{r.path}</span>
                  <span class="badge badge-claude">{r.actions.slice(0, 2).join(', ')}</span>
                </div>
              </button>
            )}</For>
          </div>
        </Show>

        <Show when={tab() === 'browse'}>
          <div class="card" style={{ padding: '6px' }}>
            <Show when={loaded()} fallback={<div class="muted empty-line" role="status">Loading files…</div>}>
              <For each={sorted()} fallback={<Show when={!error()}><div class="muted empty-line">Empty folder</div></Show>}>{(e) => (
                <div style={{ display: 'flex', 'align-items': 'center', gap: '4px' }}>
                  <button class="chat-row" style={{ flex: '1' }} onClick={() => e.type === 'dir' ? void load(e.path) : openEntry(e.path)}>
                    <div class="chat-row-top">
                      <Icon name={e.type === 'dir' ? 'folder' : 'file'} size={17} class={e.type === 'dir' ? 'file-icon is-folder' : 'file-icon'}/>
                      <span class="chat-row-title">{e.name}</span>
                      <Show when={e.type === 'file'}><span class="chat-row-time">{e.size < 1024 ? `${e.size}B` : `${Math.round(e.size / 1024)}K`}</span></Show>
                    </div>
                  </button>
                  <button class="btn btn-ghost btn-icon" title={`Delete ${e.name}`} aria-label={`Delete ${e.name}`} onClick={ev => void handleDelete(ev, e)}><Icon name="trash"/></button>
                </div>
              )}</For>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}

export function DiffTab(props: { sessionId: string }) {
  const [data, setData] = createSignal<{ isGit: boolean; root?: string; files: Array<{ status: string; path: string }>; diff: string } | null>(null)
  const [loaded, setLoaded] = createSignal(false)
  const [error, setError] = createSignal('')
  let loadGen = 0
  let loadAbort: AbortController | null = null

  async function load(sid = props.sessionId, reset = false) {
    const myGen = ++loadGen
    loadAbort?.abort()
    const ac = new AbortController()
    loadAbort = ac
    if (reset) { setData(null); setLoaded(false); setError('') }
    try {
      const res = await fetchDiff(sid, { signal: ac.signal })
      if (myGen !== loadGen || ac.signal.aborted) return
      setData(res)
      setError('')
    } catch (e: any) {
      if (myGen !== loadGen || ac.signal.aborted) return
      setError(e?.message || 'Could not load diff')
    } finally {
      if (myGen === loadGen && !ac.signal.aborted) setLoaded(true)
    }
  }
  createEffect(() => {
    const sid = props.sessionId
    void load(sid, true)
    onCleanup(() => { loadAbort?.abort() })
  })

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
          <strong style={{ flex: '1' }}>Workspace Git Diff</strong>
          <button class="btn" onClick={() => void load()}>Refresh</button>
        </div>
        <Show when={error()}><div class="card" style={{ color: 'var(--danger)' }}>{error()}</div></Show>
        <Show when={loaded()} fallback={<div class="card" style={{ color: 'var(--text-muted)' }} role="status">Loading Git diff…</div>}>
          <Show when={data()?.isGit} fallback={<Show when={!error()}><div class="card" style={{ color: 'var(--text-muted)' }}>This chat's workspace folder is not a Git repository.</div></Show>}>
          <div class="card">
            <strong class="with-count">Changed files <Count n={data()!.files.length}/></strong>
            <For each={data()!.files} fallback={<div style={{ color: 'var(--text-muted)' }}>Working tree clean.</div>}>{(f) => (
              <div style={{ 'font-family': 'var(--mono)', 'font-size': '12.5px' }}>
                <span style={{ color: 'var(--warn)', 'margin-right': '8px' }}>{f.status}</span>{f.path}
              </div>
            )}</For>
          </div>
          <Show when={data()!.diff}>
            <div class="card" style={{ padding: '0', overflow: 'hidden' }}>
              <div class="diff-box" style={{ 'max-height': '65vh' }}>
                <For each={data()!.diff.split('\n')}>{(line) => (
                  <div class={`diff-line ${line.startsWith('+') && !line.startsWith('+++') ? 'diff-add' : line.startsWith('-') && !line.startsWith('---') ? 'diff-del' : line.startsWith('@@') ? 'diff-hunk' : ''}`}>
                    {line || ' '}
                  </div>
                )}</For>
              </div>
            </div>
          </Show>
          </Show>
        </Show>
      </div>
    </div>
  )
}
