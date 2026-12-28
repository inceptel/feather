import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { Count, Icon } from './Icon'
import { fetchToolResult, type ChatMessage, type ContentBlock } from '../api'
import { ansiToHtml, renderMarkdown } from '../lib/markdown'
import { excludeImagesByKey, extractImagesFromToolBlocks, toolOutputImageSrc, type InlineImageItem } from '../lib/mediaExtract'
import { fileUrl } from '../lib/path'
import {
  TOOL_ICONS,
  activityDescription,
  extractCommand,
  extractFilePath,
  extractSteps,
  extractUnifiedDiff,
  extractWriteContent,
  formatReadableKv,
  toolImagePath,
  toolOutputDisplay,
  toolSummary,
} from '../lib/tools'
import { ImageGallery } from './ImageGallery'

export function ToolBlock(props: {
  sessionId: string
  block: ContentBlock
  result?: ContentBlock
  cwd?: string
  onOpenLightbox: (images: InlineImageItem[], index?: number) => void
  onOpenFile?: (path: string, line?: number) => void
}) {
  const inp = () => props.block.input || {}
  const pres = createMemo(() => toolSummary(props.block.name || '', inp(), props.block.intent || ''))
  const diff = createMemo(() => extractUnifiedDiff(props.block.name || '', inp()))
  const cmd = () => pres().name === 'Bash' ? extractCommand(inp()) : ''
  const writeText = () => pres().name === 'Write' ? extractWriteContent(inp()) : ''
  const fp = () => extractFilePath(inp())
  const isRead = () => pres().name === 'Read'
  const steps = createMemo(() => pres().name === 'Steps' ? extractSteps(inp()) : null)
  const isAgent = () => pres().name === 'Agent'
  const viewImg = () => toolImagePath(props.block.name || '', inp(), props.cwd)
  const [detail, setDetail] = createSignal<ContentBlock>()
  const [loadStatus, setLoadStatus] = createSignal<'idle' | 'loading' | 'error'>('idle')
  const output = createMemo(() => toolOutputDisplay(detail() ?? props.result))
  const request = new AbortController()
  onCleanup(() => request.abort())
  async function loadOutput() {
    const ref = props.result
    if (!ref?.deferredCursor || detail() || loadStatus() === 'loading') return
    setLoadStatus('loading')
    try {
      const result = await fetchToolResult(props.sessionId, ref, request.signal)
      if (!request.signal.aborted) { setDetail(result); setLoadStatus('idle') }
    } catch (error) {
      if (request.signal.aborted) return
      console.warn('[chat] could not fetch tool output:', error)
      setLoadStatus('error')
    }
  }
  const resultImgSrcs = createMemo(() => output().images.map(toolOutputImageSrc).filter(Boolean))
  const [useFallbackImg, setUseFallbackImg] = createSignal(false)
  const [imgFailed, setImgFailed] = createSignal(false)
  createEffect(() => {
    viewImg()
    resultImgSrcs()
    setUseFallbackImg(false)
    setImgFailed(false)
  })
  const lineCount = () => output().text ? output().text.split('\n').length : 0
  const kvRows = createMemo(() => formatReadableKv(inp()))

  const icon = () => TOOL_ICONS[pres().name] || 'tool'
  const statusMark = () => props.result?.is_error ? 'failed' : props.result ? 'check' : 'progress'
  const statusColor = () => props.result?.is_error ? 'var(--danger)' : props.result ? 'var(--accent)' : 'var(--warn)'
  const lineRange = () => {
    const s = inp()?.StartLine ?? inp()?.offset
    const e = inp()?.EndLine
    if (!s && !e) return ''
    return e ? `L${s || 1}–${e}` : `L${s}`
  }

  return (
    <details class="tool-card" onToggle={e => { if (e.currentTarget.open) void loadOutput() }}>
      <summary>
        <span class="tool-state" style={{ color: statusColor() }}><Icon name={statusMark()} size={14}/></span>
        <span class="tool-name"><Icon name={icon()} size={14}/>{pres().name}</span>
        <span style={{ color: 'var(--text-muted)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{pres().summary}</span>
      </summary>
      <div class="tool-body">
        <Show when={viewImg()}>{(imgPath) => {
          const primarySrc = () => fileUrl(imgPath())
          const fallbackSrc = () => resultImgSrcs().length === 1 ? resultImgSrcs()[0] : ''
          const label = () => imgPath().split('/').pop() || 'tool image'
          const activeSrc = () => (useFallbackImg() && fallbackSrc()) ? fallbackSrc() : primarySrc()
          return (
            <div style={{ padding: '8px 10px' }}>
              <Show
                when={!imgFailed()}
                fallback={
                  <div class="muted" style={{ 'font-size': '12px' }} data-testid="tool-img-unavailable">
                    Image file unavailable on disk
                  </div>
                }
              >
                <Show
                  when={useFallbackImg() && fallbackSrc()}
                  fallback={
                    <img
                      class="msg-img"
                      src={primarySrc()}
                      alt={label()}
                      loading="lazy"
                      onClick={() => props.onOpenLightbox([{ src: activeSrc(), label: label(), localPath: imgPath() }], 0)}
                      onError={() => {
                        if (fallbackSrc()) setUseFallbackImg(true)
                        else setImgFailed(true)
                      }}
                    />
                  }
                >
                  <img
                    class="msg-img"
                    src={fallbackSrc()}
                    alt={label()}
                    loading="lazy"
                    onClick={() => props.onOpenLightbox([{ src: fallbackSrc(), label: label(), localPath: imgPath() }], 0)}
                    onError={() => setImgFailed(true)}
                  />
                </Show>
              </Show>
            </div>
          )
        }}</Show>

        <Show when={steps()}>{(list) => (
          <div class="tool-steps">
            <For each={list()}>{(s) => (
              <div class={`tool-step tool-step-${s.status}`}>
                <span class="tool-step-mark"><Icon name={s.status === 'done' ? 'done' : s.status === 'in_progress' ? 'progress' : s.status === 'failed' ? 'failed' : 'circle'} size={14}/></span>
                <span>{s.title}</span>
              </div>
            )}</For>
          </div>
        )}</Show>

        <Show when={diff()}>{(lines) => (
          <>
            <Show when={fp()}>
              <div class="tool-file-bar">
                <button type="button" class="tool-file-link" onClick={() => props.onOpenFile?.(fp())}><Icon name="diff" size={14}/>{fp()}</button>
              </div>
            </Show>
            <div class="diff-box">
              <For each={lines()}>{(l) => (
                <div class={`diff-line ${l.kind === 'add' ? 'diff-add' : l.kind === 'del' ? 'diff-del' : l.kind === 'hunk' ? 'diff-hunk' : ''}`}>
                  {l.line || ' '}
                </div>
              )}</For>
            </div>
          </>
        )}</Show>

        <Show when={!diff() && cmd()}>
          <div class="tool-cmd">
            <span class="tool-cmd-prompt">$</span>
            <pre class="tool-cmd-text">{cmd()}</pre>
          </div>
        </Show>

        <Show when={!diff() && isRead() && fp()}>
          <div class="tool-file-bar">
            <button type="button" class="tool-file-link" onClick={() => props.onOpenFile?.(fp(), Number(inp()?.StartLine) || undefined)}>
              <Icon name="file" size={14}/>{fp()}{lineRange() ? ` · ${lineRange()}` : ''}
            </button>
          </div>
        </Show>

        <Show when={!diff() && writeText()}>
          <Show when={fp()}>
            <div class="tool-file-bar">
              <button type="button" class="tool-file-link" onClick={() => props.onOpenFile?.(fp())}><Icon name="pencil" size={14}/>{fp()}</button>
            </div>
          </Show>
          <pre class="tool-pre diff-add">{writeText().slice(0, 2500)}</pre>
        </Show>

        <Show when={isAgent()}>
          <div class="tool-kv">
            <Show when={inp()?.Role || inp()?.TypeName}>
              <div class="tool-kv-row">
                <span class="tool-kv-k">Agent</span>
                <span class="tool-kv-v">{[inp()?.Role, inp()?.TypeName].filter(Boolean).join(' · ')}</span>
              </div>
            </Show>
            <Show when={inp()?.Prompt || inp()?.prompt || inp()?.description}>
              <div class="tool-kv-row">
                <span class="tool-kv-k">Task</span>
                <span class="tool-kv-v">{String(inp()?.Prompt || inp()?.prompt || inp()?.description).slice(0, 600)}</span>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={!diff() && !cmd() && !writeText() && !viewImg() && !steps() && !isRead() && !isAgent() && kvRows().length > 0}>
          <div class="tool-kv">
            <For each={kvRows()}>{(row) => (
              <div class="tool-kv-row">
                <span class="tool-kv-k">{row.key}</span>
                <span class="tool-kv-v">{row.value}</span>
              </div>
            )}</For>
          </div>
        </Show>

        <Show when={loadStatus() === 'loading'}><div class="muted" role="status">Loading output…</div></Show>
        <Show when={loadStatus() === 'error'}>
          <button type="button" class="btn" onClick={loadOutput}>Retry loading output</button>
        </Show>
        <Show when={resultImgSrcs().length > 0 && !viewImg()}>
          <div class="msg-attachments" style={{ padding: '8px 10px', 'border-top': '1px solid var(--border)' }}>
            <For each={resultImgSrcs()}>{(src, idx) => {
              const all = () => resultImgSrcs().map((s, i) => ({
                src: s,
                label: `Tool result #${i + 1}`,
              }))
              return (
                <img
                  class="msg-img"
                  src={src}
                  alt={`Tool result #${idx() + 1}`}
                  loading="lazy"
                  onClick={() => props.onOpenLightbox(all(), idx())}
                />
              )
            }}</For>
          </div>
        </Show>

        <Show when={output().text || output().truncatedFile}>
          <div style={{ 'border-top': '1px solid var(--border)' }}>
            <div class="tool-out-bar">
              <span style={{ color: props.result?.is_error ? 'var(--danger)' : 'var(--text-muted)' }}>
                {props.result?.is_error ? 'error' : 'output'} · {lineCount()} {lineCount() === 1 ? 'line' : 'lines'}
              </span>
              <Show when={output().exitCode !== undefined}>
                <span class={`tool-exit-badge ${output().exitCode === 0 ? 'ok' : 'err'}`}>exit {output().exitCode}</span>
              </Show>
              <Show when={output().truncatedFile}>{(tf) => (
                <button type="button" class="tool-file-link" style={{ 'margin-left': 'auto', 'font-size': '11px' }} onClick={() => props.onOpenFile?.(tf())}>
                  Full output<Icon name="open" size={13}/>
                </button>
              )}</Show>
            </div>
            <Show when={output().text}>
              <div class="tool-pre" innerHTML={ansiToHtml(output().text.slice(0, 3000) + (output().text.length > 3000 ? '\n… (truncated)' : ''))} />
            </Show>
          </div>
        </Show>
      </div>
    </details>
  )
}

export function ActivityGroup(props: {
  sessionId: string
  groupKey: string
  messages: ChatMessage[]
  resultsById: Map<string, ContentBlock>
  cwd?: string
  open: boolean
  onToggle: (open: boolean) => void
  excludeImages?: InlineImageItem[]
  galleryCollapsed?: boolean
  onToggleGallery?: (collapsed: boolean) => void
  onOpenLightbox: (images: InlineImageItem[], index?: number) => void
  onOpenFile?: (path: string, line?: number) => void
}) {
  // Long sessions can have hundreds of hidden tools. Build their cards only
  // while the activity is expanded, leaving the summary and counts available.
  const [expanded, setExpanded] = createSignal(props.open)
  const flatBlocks = createMemo(() => {
    const out: ContentBlock[] = []
    for (const m of props.messages) {
      for (const b of m.content || []) {
        if ((b.type === 'thinking' && b.thinking?.trim()) || b.type === 'tool_use') out.push(b)
      }
    }
    return out
  })

  const inlineImages = createMemo(() => {
    const raw = extractImagesFromToolBlocks(flatBlocks(), props.resultsById, props.cwd)
    return excludeImagesByKey(raw, props.excludeImages || [])
  })

  const stats = createMemo(() => {
    let pending = 0
    let errors = 0
    let latestLabel = ''
    for (const b of flatBlocks()) {
      if (b.type === 'tool_use') {
        const res = b.id ? props.resultsById.get(b.id) : undefined
        if (!res) pending++
        else if (res.is_error) errors++
        latestLabel = activityDescription(b.name || '', b.input || {}, b.intent || '')
      } else if (b.type === 'thinking' && !latestLabel) {
        latestLabel = 'Thinking'
      }
    }
    const count = flatBlocks().length
    return { pending, errors, count, latestLabel: latestLabel || `${count} steps` }
  })

  const indicatorColor = () =>
    stats().errors > 0 ? 'var(--danger)' : stats().pending > 0 ? 'var(--warn)' : 'var(--accent)'

  return (
    <div class="activity-wrap">
      <details
        class="activity-group"
        open={expanded()}
        onToggle={e => { setExpanded(e.currentTarget.open); props.onToggle(e.currentTarget.open) }}
      >
        <summary class="activity-summary">
          <span class="activity-dot" style={{ color: indicatorColor() }}>
            <Icon name={stats().pending > 0 ? 'progress' : stats().errors > 0 ? 'failed' : 'done'} size={15}/>
          </span>
          <span class="activity-title">Activity</span>
          <span class="activity-desc">{stats().latestLabel}</span>
          <span class="activity-count"><Count n={stats().count} max={999}/>{' '}{stats().count === 1 ? 'step' : 'steps'}</span>
          <Icon name="chevron-down" size={15} class="turn"/>
        </summary>
        <div class="activity-body">
          <For each={expanded() ? flatBlocks() : []}>{(block) => (
            <>
              <Show when={block.type === 'thinking' && block.thinking}>
                <details class="tool-card" style={{ 'border-left-color': 'rgba(192,132,252,0.5)' }}>
                  <summary style={{ color: 'var(--purple)' }}><Icon name="brain" size={14}/>Reasoning</summary>
                  <div class="tool-body" style={{ padding: '10px 12px', 'font-size': '12.5px', color: 'var(--text-secondary)' }}>
                    <div class="markdown" innerHTML={renderMarkdown(block.thinking!)} />
                  </div>
                </details>
              </Show>
              <Show when={block.type === 'tool_use'}>
                <ToolBlock
                  sessionId={props.sessionId}
                  block={block}
                  result={block.id ? props.resultsById.get(block.id) : undefined}
                  cwd={props.cwd}
                  onOpenLightbox={props.onOpenLightbox}
                  onOpenFile={props.onOpenFile}
                />
              </Show>
            </>
          )}</For>
        </div>
      </details>

      <Show when={inlineImages().length > 0}>
        <ImageGallery
          images={inlineImages()}
          collapsed={props.galleryCollapsed}
          onToggleCollapsed={props.onToggleGallery}
          onOpenLightbox={props.onOpenLightbox}
        />
      </Show>
    </div>
  )
}
