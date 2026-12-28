import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import { ArrowUp, ChevronRight, Folder, FolderOpen, Search, X } from 'lucide-solid'
import { fetchChatLinks, fetchFiles } from '../api'
import { Empty, FileGlyph, fileInfo, Round, Warning } from './controls'
import { linksOnScreen } from './links'
import { filterText } from './library'
import { fileResource, resourceFor, resourceKey, type Resource } from './workspace'

function readableSize(size: number) {
  if (size >= 1048576) return (size / 1048576).toFixed(1) + ' MB'
  return size >= 1024 ? Math.round(size / 1024) + ' KB' : size + ' B'
}

export function Files(props: {
  id: string; cwd: string; thread: HTMLElement; tick: number; revision: number
  folder: string | null; browse: (folder: string | null) => void
  open: (resource: Resource) => void
}) {
  type Listing = Awaited<ReturnType<typeof fetchFiles>>
  const [listing, setListing] = createSignal<Listing>()
  const [saved, setSaved] = createSignal<{ resource: Resource; front?: boolean; missing?: boolean }[]>([])
  const [inChat, setInChat] = createSignal<Resource[]>([])
  const [error, setError] = createSignal('')
  const [loading, setLoading] = createSignal(false)
  const [tick, reload] = createSignal(0)
  const [q, setQ] = createSignal('')
  const filter = (s: string) => !q() || filterText(s).includes(filterText(q()))
  const path = () => props.folder || props.cwd
  let scroll!: HTMLDivElement
  function go(p: string | null) { props.browse(p); setQ(''); scroll.scrollTop = 0 }
  createEffect(() => {
    const cwd = props.cwd, root = props.thread
    props.revision
    queueMicrotask(() => setInChat(linksOnScreen(root, cwd)))
  })
  createEffect(() => {
    let closed = false
    const id = props.id, cwd = props.cwd, current = props.folder
    props.tick; tick()
    onCleanup(() => { closed = true })
    setLoading(true)
    setError('')
    if (current === null) {
      void fetchChatLinks(id).then(res => {
        if (closed) return
        setSaved(res.links.flatMap(link => {
          const resource = resourceFor(link.target, link.label, cwd)
          return resource ? [{ resource, front: link.front, missing: link.missing }] : []
        }).sort((a,b) => Number(!!b.front) - Number(!!a.front)))
      }).catch(e => {
        if (!closed) { console.warn('[files] links', e); setError('Couldn’t load saved links.') }
      }).finally(() => { if (!closed) setLoading(false) })
    } else {
      setListing(undefined)
      void fetchFiles(current).then(res => {
        if (closed) return
        if (!Array.isArray(res.entries)) throw new Error('Invalid folder response')
        setListing(res)
      }).catch(e => {
        if (!closed) { console.warn('[files] folder', e); setError('Couldn’t open this folder.') }
      }).finally(() => { if (!closed) setLoading(false) })
    }
  })
  const savedMatches = createMemo(() => saved().filter(s => filter(s.resource.title + ' ' + s.resource.target)))
  const others = createMemo(() => {
    const keys = new Set(saved().map(s => resourceKey(s.resource)))
    return inChat().filter(r => !keys.has(resourceKey(r)) && filter(r.title + ' ' + r.target))
  })
  const entries = createMemo(() => (listing()?.entries || []).filter(e => filter(e.name)).sort((a,b) => b.mtime - a.mtime))
  function row(r: Resource, sub = '', missing = false, front = false) {
    return <button class="file-row hit-row" disabled={missing} onClick={() => props.open(r)}>
      <FileGlyph resource={r} /><span class="hit-body">
        <strong>{r.title}</strong><small classList={{ mint: front }}>{missing ? 'File missing' : front ? 'Front page' : sub || fileInfo(r)}</small>
      </span><ChevronRight size={17}/>
    </button>
  }
  return <section class="scroll file-list" ref={scroll}>
    <header class="view-name"><h1>{props.folder === null ? 'Files & links' : 'Folder'}</h1>
      <Show when={props.folder !== null}><button class="text-btn" onClick={() => go(null)}>Chat files</button></Show>
    </header>
    <label class="find-field"><Search size={19}/><input aria-label="Filter files" type="search" placeholder="Filter files and links" value={q()}
      onInput={e => setQ(e.currentTarget.value)} />
      <Show when={q()}><Round label="Clear filter" press={() => setQ('')}><X size={18}/></Round></Show>
    </label>
    <Show when={error()}><Warning text={error()} retry={() => reload(n => n + 1)} /></Show>
    <Show when={props.folder === null} fallback={
      <>
        <button class="folder-line" onClick={() => listing()?.parent ? go(listing()!.parent) : go(null)}>
          <ArrowUp size={19}/><span>{listing()?.dir || path()}</span>
        </button>
        <For each={entries()}>{e => e.type === 'dir' ?
          <button class="hit-row file-row" onClick={() => go(e.path)}><span class="file-badge sand"><Folder/></span>
            <span class="hit-body"><strong>{e.name}</strong><small>Folder</small></span><ChevronRight size={17}/></button>
          : row(fileResource(e.path, e.name), readableSize(e.size))
        }</For>
        <Show when={!entries().length && !error() && !loading()}><Empty title={q() ? 'No matching files' : 'This folder is empty'}/></Show>
      </>
    }>
      <Show when={props.cwd}>
        <button class="folder-line" onClick={() => go(props.cwd)}><FolderOpen size={19}/><span>Project folder</span><ChevronRight size={17}/></button>
      </Show>
      <Show when={savedMatches().length}>
        <h2 class="section-label">Saved in this chat</h2>
        <For each={savedMatches()}>{s => row(s.resource, '', s.missing, s.front)}</For>
      </Show>
      <Show when={others().length}>
        <h2 class="section-label">From loaded messages</h2>
        <For each={others()}>{r => row(r)}</For>
      </Show>
      <Show when={!savedMatches().length && !others().length && !error() && !loading()}>
        <Empty title={q() ? 'No matches' : 'No links here yet'}>{q() ? '' : 'Files and links from this conversation will appear here.'}</Empty>
      </Show>
    </Show>
    <Show when={loading()}><p class="caption" role="status">Loading…</p></Show>
  </section>
}
