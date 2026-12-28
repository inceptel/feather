import { Icon } from './Icon'
import { ReviewVideo } from '../live/ReviewVideo'
import { Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { enhanceMarkdownDom, highlightSource, renderMarkdown } from '../lib/markdown'
import { deliverFile, fetchLocalFile, isIosTouchDevice } from '../lib/fileTransfer'
import { fileKind, fileUrl, pageUrl } from '../lib/path'
import { createFileFullscreen, FullscreenButton } from './FileFullscreen'

const MAX_TEXT_BYTES = 2 * 1024 * 1024

export function AttachmentPdf(props: { src: string; name: string; close: () => void }) {
  let modal!: HTMLDivElement
  const view = createFileFullscreen(() => modal)
  return <div ref={modal} class="md-table-modal pdf-attachment" role="dialog" aria-modal="true"
    aria-label={props.name} classList={view.classes()}>
    <div class="md-table-modal-bar viewer-bar">
      <span>{props.name}</span>
      <FullscreenButton view={view}/>
      <a class="btn" href={props.src} target="_blank" rel="noopener">Open<Icon name="open" size={15}/></a>
      <button class="btn btn-ghost" aria-label="Close PDF" onClick={props.close}><Icon name="close" size={18}/></button>
    </div>
    <iframe src={props.src} title={props.name} />
  </div>
}

export function FilePreviewDrawer(props: {
  sessionId?: string
  path: string
  line?: number
  onClose: () => void
  onOpenFile?: (path: string, line?: number) => void
}) {
  const [content, setContent] = createSignal('')
  const [error, setError] = createSignal('')
  const [loading, setLoading] = createSignal(false)
  const [mode, setMode] = createSignal<'preview' | 'source'>('preview')
  const [wrap, setWrap] = createSignal(true)
  const [imgError, setImgError] = createSignal(false)
  const [expandedTable, setExpandedTable] = createSignal<string | null>(null)
  let bodyRef: HTMLDivElement | undefined
  let panel!: HTMLDivElement
  const view = createFileFullscreen(() => panel)
  let loadGen = 0

  const kind = () => fileKind(props.path)
  const ext = () => (props.path.split('.').pop() || '').toLowerCase()
  const isTextLike = () => kind() === 'md' || kind() === 'html' || kind() === 'text'

  async function loadText(targetPath: string) {
    const myGen = ++loadGen
    setLoading(true)
    setError('')
    setContent('')
    try {
      const res = await fetch(fileUrl(targetPath))
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const len = Number(res.headers.get('content-length') || 0)
      if (len > MAX_TEXT_BYTES) throw new Error('File exceeds 2 MB text preview limit — use Download')
      const buf = await res.arrayBuffer()
      if (myGen !== loadGen) return
      if (buf.byteLength > MAX_TEXT_BYTES) throw new Error('File exceeds 2 MB text preview limit — use Download')
      const bytes = new Uint8Array(buf)
      const checkLen = Math.min(bytes.length, 8192)
      for (let i = 0; i < checkLen; i++) {
        if (bytes[i] === 0) throw new Error('Binary file — use Download to open locally')
      }
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
      setContent(text)
    } catch (e: any) {
      if (myGen === loadGen) setError(e?.message || 'Could not load file')
    } finally {
      if (myGen === loadGen) setLoading(false)
    }
  }

  createEffect(() => {
    const p = props.path
    const k = fileKind(p)
    setImgError(false)
    setMode(k === 'md' || k === 'html' ? 'preview' : 'source')
    if (k === 'md' || k === 'html' || k === 'text') void loadText(p)
  })

  createEffect(() => {
    const c = content()
    const m = mode()
    const targetLine = props.line
    if (!c) return
    queueMicrotask(() => {
      if (bodyRef && m === 'preview' && kind() === 'md') {
        enhanceMarkdownDom(bodyRef, html => setExpandedTable(html))
      }
      if (bodyRef && m === 'source' && targetLine && targetLine > 0) {
        const lineEl = bodyRef.querySelector(`[data-line="${targetLine}"]`)
        lineEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    })
  })

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (expandedTable()) { e.preventDefault(); setExpandedTable(null) }
        else { e.preventDefault(); props.onClose() }
      }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => { loadGen++; window.removeEventListener('keydown', onKey) })
  })

  const [saving, setSaving] = createSignal(false)
  const [readyToTap, setReadyToTap] = createSignal(false)
  let cachedFile: { path: string; file: File } | null = null
  const ios = isIosTouchDevice()
  async function handleDownload() {
    if (saving()) return
    const fname = props.path.split('/').filter(Boolean).at(-1) || 'file'
    try {
      let file = cachedFile?.path === props.path ? cachedFile.file : null
      if (!file) {
        setSaving(true)
        file = await fetchLocalFile(props.path, fname)
        cachedFile = { path: props.path, file }
        setSaving(false)
      }
      const outcome = await deliverFile(file)
      setReadyToTap(outcome === 'needs-tap')
    } catch (e) {
      setSaving(false)
      console.warn('[preview] download failed', e)
    }
  }

  const numberedLines = () => content().split('\n')

  return (
    <div class="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) props.onClose() }}>
      <div class="modal file-preview" ref={panel} classList={view.classes()}>
        <div class="topbar viewer-bar" style={{ 'flex-wrap': 'wrap', gap: '6px' }}>
          <strong style={{ flex: '1', 'font-size': '13px', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'min-width': '120px' }}>
            {props.path}{props.line ? `:${props.line}` : ''}
          </strong>
          <Show when={kind() === 'md' || kind() === 'html'}>
            <button class={`pill ${mode() === 'preview' ? 'active' : ''}`} onClick={() => setMode('preview')}>Preview</button>
            <button class={`pill ${mode() === 'source' ? 'active' : ''}`} onClick={() => setMode('source')}>Source</button>
          </Show>
          <Show when={mode() === 'source' && isTextLike()}>
            <button class={`pill ${wrap() ? 'active' : ''}`} onClick={() => setWrap(v => !v)}>Wrap</button>
          </Show>
          <Show when={kind() === 'html'}>
            <a class="btn btn-primary" href={pageUrl(props.path)} target="_blank" rel="noopener">Live<Icon name="open" size={15}/></a>
          </Show>
          <Show when={kind() === 'video' || kind() === 'pdf'}><FullscreenButton view={view}/></Show>
          <button type="button" class="btn" disabled={saving()} onClick={() => void handleDownload()}>
            {saving() ? 'Preparing…' : readyToTap() ? 'Tap to save' : ios ? 'Save / Share' : 'Download'}
          </button>
          <button class="btn btn-ghost" aria-label="Close file preview" onClick={props.onClose}><Icon name="close" size={18}/></button>
        </div>

        <div ref={bodyRef} class="scroll-body" style={{ padding: view.active() || kind() === 'pdf' || (kind() === 'html' && mode() === 'preview') ? '0' : '16px' }}>
          <Show when={kind() === 'image'}>
            <Show
              when={!imgError()}
              fallback={<div class="muted">Image not found on disk (file may have been moved or deleted).</div>}
            >
              <img
                src={fileUrl(props.path)}
                alt={props.path}
                style={{ 'max-width': '100%', 'border-radius': '8px' }}
                onError={() => setImgError(true)}
              />
            </Show>
          </Show>
          <Show when={kind() === 'video'}>
            <ReviewVideo path={props.path} sessionId={props.sessionId}/>
          </Show>
          <Show when={kind() === 'audio'}>
            <audio src={fileUrl(props.path)} controls style={{ width: '100%' }} />
          </Show>
          <Show when={kind() === 'pdf'}>
            <iframe title="PDF preview" src={fileUrl(props.path)} style={{ width: '100%', height: '100%', border: 'none' }} />
          </Show>
          <Show when={kind() === 'html' && mode() === 'preview'}>
            <iframe src={fileUrl(props.path)} sandbox="" style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }} />
          </Show>
          <Show when={isTextLike() && !(kind() === 'html' && mode() === 'preview')}>
            <Show when={loading()}><div class="muted">Loading…</div></Show>
            <Show when={error()}>
              <div style={{ display: 'flex', 'align-items': 'center', gap: '10px', color: 'var(--warn)' }}>
                <span>{error()}</span>
                <button class="btn" onClick={() => void loadText(props.path)}>Retry</button>
              </div>
            </Show>
            <Show when={!loading() && !error()}>
              <Show when={content().length === 0}>
                <div class="muted">(Empty file)</div>
              </Show>
              <Show when={content().length > 0 && kind() === 'md' && mode() === 'preview'}>
                <div class="markdown" innerHTML={renderMarkdown(content())} />
              </Show>
              <Show when={content().length > 0 && (kind() !== 'md' || mode() === 'source')}>
                <Show when={props.line} fallback={
                  <pre class={`code-preview ${wrap() ? 'wrap' : ''}`}><code class="hljs" innerHTML={highlightSource(content(), ext())} /></pre>
                }>
                  <div class={`code-lines ${wrap() ? 'wrap' : ''}`}>
                    {numberedLines().map((ln, idx) => (
                      <div data-line={idx + 1} class={`code-line ${props.line === idx + 1 ? 'code-line-hl' : ''}`}>
                        <span class="code-ln">{idx + 1}</span>
                        <span class="code-txt">{ln || ' '}</span>
                      </div>
                    ))}
                  </div>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>

        <Show when={expandedTable()}>{(html) => (
          <div class="md-table-modal" role="dialog" aria-modal="true" aria-label="Expanded table">
            <div class="md-table-modal-bar">
              <span>Table</span>
              <button class="btn btn-ghost" aria-label="Close expanded table" onClick={() => setExpandedTable(null)}><Icon name="close" size={19}/></button>
            </div>
            <div class="md-table-modal-body" innerHTML={html()} />
          </div>
        )}</Show>
      </div>
    </div>
  )
}
