import { For, Show, createMemo } from 'solid-js'
import type { ChatMessage, ContentBlock } from '../api'
import { ansiToHtml, renderMarkdown } from '../lib/markdown'
import { fileUrl } from '../lib/path'
import {
  TOOL_ICONS,
  activityDescription,
  extractCommand,
  extractFilePath,
  extractUnifiedDiff,
  extractWriteContent,
  toolImagePath,
  toolOutputDisplay,
  toolSummary,
} from '../lib/tools'

export function ToolBlock(props: {
  block: ContentBlock
  result?: ContentBlock
  onLightbox: (src: string) => void
}) {
  const inp = () => props.block.input || {}
  const pres = createMemo(() => toolSummary(props.block.name || '', inp(), props.block.intent || ''))
  const diff = createMemo(() => extractUnifiedDiff(props.block.name || '', inp()))
  const cmd = () => pres().name === 'Bash' ? extractCommand(inp()) : ''
  const writeText = () => pres().name === 'Write' ? extractWriteContent(inp()) : ''
  const fp = () => extractFilePath(inp())
  const viewImg = () => toolImagePath(props.block.name || '', inp())
  const output = createMemo(() => toolOutputDisplay(props.result))
  const lineCount = () => output().text ? output().text.split('\n').length : 0

  const icon = () => TOOL_ICONS[pres().name] || '⚙'
  const statusMark = () => props.result?.is_error ? '✗' : props.result ? '✓' : '●'
  const statusColor = () => props.result?.is_error ? 'var(--danger)' : props.result ? 'var(--accent)' : 'var(--warn)'

  return (
    <details class="tool-card">
      <summary>
        <span style={{ color: statusColor(), 'font-weight': '700', 'flex-shrink': '0' }}>{statusMark()}</span>
        <span style={{ 'font-weight': '600', 'white-space': 'nowrap', 'flex-shrink': '0' }}>{icon()} {pres().name}</span>
        <span style={{ color: 'var(--text-muted)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{pres().summary}</span>
      </summary>
      <div class="tool-body">
        <Show when={viewImg()}>{(imgPath) => (
          <div style={{ padding: '8px 10px' }}>
            <img
              class="msg-img"
              src={fileUrl(imgPath())}
              alt={imgPath().split('/').pop() || 'tool image'}
              loading="lazy"
              onClick={() => props.onLightbox(fileUrl(imgPath()))}
            />
          </div>
        )}</Show>
        <Show when={diff()}>{(lines) => (
          <div class="diff-box">
            <For each={lines()}>{(l) => (
              <div class={`diff-line ${l.kind === 'add' ? 'diff-add' : l.kind === 'del' ? 'diff-del' : l.kind === 'hunk' ? 'diff-hunk' : ''}`}>
                {l.line || ' '}
              </div>
            )}</For>
          </div>
        )}</Show>
        <Show when={!diff() && cmd()}>
          <pre class="tool-pre" style={{ color: 'var(--warn)' }}>{cmd()}</pre>
        </Show>
        <Show when={!diff() && writeText()}>
          <pre class="tool-pre diff-add">{fp() ? `${fp()}\n\n` : ''}{writeText().slice(0, 2500)}</pre>
        </Show>
        <Show when={!diff() && !cmd() && !writeText() && !viewImg() && Object.keys(inp()).length > 0}>
          <pre class="tool-pre" style={{ color: 'var(--text-secondary)' }}>{JSON.stringify(inp(), null, 2).slice(0, 1500)}</pre>
        </Show>
        <Show when={output().images.length > 0}>
          <div class="msg-attachments" style={{ padding: '8px 10px', 'border-top': '1px solid var(--border)' }}>
            <For each={output().images}>{(img) => {
              const src = `data:${img.mediaType};base64,${img.data}`
              return <img class="msg-img" src={src} alt="Tool result" loading="lazy" onClick={() => props.onLightbox(src)} />
            }}</For>
          </div>
        </Show>
        <Show when={output().text}>
          <div style={{ 'border-top': '1px solid var(--border)' }}>
            <div style={{ padding: '4px 10px', 'font-size': '10px', 'font-weight': '700', 'text-transform': 'uppercase', color: props.result?.is_error ? 'var(--danger)' : 'var(--text-muted)' }}>
              {props.result?.is_error ? 'error' : 'output'} · {lineCount()} {lineCount() === 1 ? 'line' : 'lines'}
            </div>
            <div class="tool-pre" innerHTML={ansiToHtml(output().text.slice(0, 3000) + (output().text.length > 3000 ? '\n… (truncated)' : ''))} />
          </div>
        </Show>
      </div>
    </details>
  )
}

export interface ActivityEntry {
  key: string
  blocks: ContentBlock[]
}

export function ActivityGroup(props: {
  groupKey: string
  messages: ChatMessage[]
  resultsById: Map<string, ContentBlock>
  open: boolean
  onToggle: (open: boolean) => void
  onLightbox: (src: string) => void
}) {
  const flatBlocks = createMemo(() => {
    const out: ContentBlock[] = []
    for (const m of props.messages) {
      for (const b of m.content || []) {
        if ((b.type === 'thinking' && b.thinking?.trim()) || b.type === 'tool_use') out.push(b)
      }
    }
    return out
  })

  const stats = createMemo(() => {
    let tools = 0
    let pending = 0
    let errors = 0
    let latestLabel = ''
    for (const b of flatBlocks()) {
      if (b.type === 'tool_use') {
        tools++
        const res = b.id ? props.resultsById.get(b.id) : undefined
        if (!res) pending++
        else if (res.is_error) errors++
        latestLabel = activityDescription(b.name || '', b.input || {}, b.intent || '')
      } else if (b.type === 'thinking' && !latestLabel) {
        latestLabel = 'Thinking'
      }
    }
    const count = flatBlocks().length
    return { tools, pending, errors, count, latestLabel: latestLabel || `${count} steps` }
  })

  const indicatorColor = () =>
    stats().errors > 0 ? 'var(--danger)' : stats().pending > 0 ? 'var(--warn)' : 'var(--accent)'

  return (
    <details
      class="activity-group"
      open={props.open}
      onToggle={e => props.onToggle((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary class="activity-summary">
        <span class="activity-dot" style={{ color: indicatorColor() }}>
          {stats().pending > 0 ? '●' : stats().errors > 0 ? '✗' : '✓'}
        </span>
        <span class="activity-title">Activity</span>
        <span class="activity-desc">{stats().latestLabel}</span>
        <span class="activity-count">{stats().count} {stats().count === 1 ? 'step' : 'steps'}</span>
      </summary>
      <div class="activity-body">
        <For each={flatBlocks()}>{(block) => (
          <>
            <Show when={block.type === 'thinking' && block.thinking}>
              <details class="tool-card" style={{ 'border-left-color': 'rgba(192,132,252,0.5)' }}>
                <summary style={{ color: 'var(--purple)' }}>◉ Reasoning</summary>
                <div class="tool-body" style={{ padding: '10px 12px', 'font-size': '12.5px', color: 'var(--text-secondary)' }}>
                  <div class="markdown" innerHTML={renderMarkdown(block.thinking!)} />
                </div>
              </details>
            </Show>
            <Show when={block.type === 'tool_use'}>
              <ToolBlock block={block} result={block.id ? props.resultsById.get(block.id) : undefined} onLightbox={props.onLightbox} />
            </Show>
          </>
        )}</For>
      </div>
    </details>
  )
}
