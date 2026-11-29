import { For, Show, createEffect, createSignal } from 'solid-js'
import { fetchDiff, fetchFiles } from '../api'
import { fileKind, fileUrl, pageUrl } from '../lib/path'
import { renderMarkdown } from '../lib/markdown'

export function FilePreviewDrawer(props: { path: string | null; onClose: () => void }) {
  const [text, setText] = createSignal('')
  const [loading, setLoading] = createSignal(false)

  createEffect(() => {
    const p = props.path
    if (!p) return
    const k = fileKind(p)
    if (['md', 'text'].includes(k)) {
      setLoading(true)
      fetch(fileUrl(p)).then(r => r.text()).then(t => setText(t)).catch(e => setText(`Error: ${e.message}`)).finally(() => setLoading(false))
    }
  })

  return (
    <Show when={props.path}>{(p) => {
      const kind = () => fileKind(p())
      return (
        <div class="modal-backdrop" onClick={props.onClose}>
          <div class="card" style={{ width: 'min(900px, 96vw)', 'max-height': '88vh', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
              <strong style={{ flex: '1', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{p().split('/').pop()}</strong>
              <Show when={kind() === 'html'}>
                <a class="btn btn-primary" href={pageUrl(p())} target="_blank" rel="noopener">Open Live Page ↗</a>
              </Show>
              <a class="btn" href={fileUrl(p())} target="_blank" rel="noopener">Raw ↗</a>
              <button class="btn btn-icon" onClick={props.onClose}>×</button>
            </div>
            <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'word-break': 'break-all' }}>{p()}</div>
            <div style={{ flex: '1', 'overflow-y': 'auto', 'max-height': '72vh' }}>
              <Show when={kind() === 'image'}><img src={fileUrl(p())} style={{ 'max-width': '100%', 'border-radius': '8px' }} /></Show>
              <Show when={kind() === 'html'}><iframe class="front-frame" src={pageUrl(p())} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" /></Show>
              <Show when={kind() === 'md'}><div class="markdown" innerHTML={renderMarkdown(loading() ? 'Loading…' : text())} /></Show>
              <Show when={kind() === 'text'}><pre class="tool-pre">{loading() ? 'Loading…' : text()}</pre></Show>
              <Show when={kind() === 'pdf'}><iframe class="front-frame" src={fileUrl(p())} /></Show>
            </div>
          </div>
        </div>
      )
    }}</Show>
  )
}

export function FilesView(props: { initialDir?: string; onOpenFile: (path: string) => void }) {
  const [dir, setDir] = createSignal(props.initialDir || '')
  const [parent, setParent] = createSignal('')
  const [entries, setEntries] = createSignal<Array<{ name: string; path: string; type: 'dir' | 'file'; size: number; mtime: number }>>([])
  const [sortBy, setSortBy] = createSignal<'mtime' | 'name'>('mtime')

  async function load(target?: string) {
    const res = await fetchFiles(target)
    setDir(res.dir); setParent(res.parent); setEntries(res.entries)
  }

  createEffect(() => { void load(props.initialDir || undefined) })

  const sorted = () => [...entries()].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    return sortBy() === 'mtime' ? b.mtime - a.mtime : a.name.localeCompare(b.name)
  })

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'flex-wrap': 'wrap' }}>
          <button class="btn" onClick={() => void load(parent())}>↑ Up</button>
          <code style={{ flex: '1', overflow: 'hidden', 'text-overflow': 'ellipsis' }}>{dir()}</code>
          <button class="btn" onClick={() => setSortBy(s => s === 'mtime' ? 'name' : 'mtime')}>Sort: {sortBy()}</button>
        </div>
        <div class="card" style={{ padding: '6px' }}>
          <For each={sorted()}>{(e) => (
            <button class="chat-row" onClick={() => e.type === 'dir' ? void load(e.path) : props.onOpenFile(e.path)}>
              <div class="chat-row-top">
                <span>{e.type === 'dir' ? '📁' : '📄'}</span>
                <span class="chat-row-title">{e.name}</span>
                <Show when={e.type === 'file'}><span class="chat-row-time">{e.size < 1024 ? `${e.size}B` : `${Math.round(e.size / 1024)}K`}</span></Show>
              </div>
            </button>
          )}</For>
        </div>
      </div>
    </div>
  )
}

export function DiffTab(props: { sessionId: string }) {
  const [data, setData] = createSignal<{ isGit: boolean; root?: string; files: Array<{ status: string; path: string }>; diff: string } | null>(null)
  async function load() { setData(await fetchDiff(props.sessionId)) }
  createEffect(() => { props.sessionId; void load() })

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
          <strong style={{ flex: '1' }}>Workspace Git Diff</strong>
          <button class="btn" onClick={() => load()}>Refresh</button>
        </div>
        <Show when={data()?.isGit} fallback={<div class="card" style={{ color: 'var(--text-muted)' }}>This chat's workspace folder is not a Git repository.</div>}>
          <div class="card">
            <strong>Changed files ({data()!.files.length})</strong>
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
      </div>
    </div>
  )
}
