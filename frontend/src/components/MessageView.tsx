import { For, Show, createMemo, createSignal } from 'solid-js'
import type { ChatMessage, ContentBlock } from '../api'
import { ansiToHtml, renderMarkdown } from '../lib/markdown'
import { TOOL_ICONS, extractCommand, extractFilePath, extractUnifiedDiff, extractWriteContent, toolSummary } from '../lib/tools'

function formatClock(iso?: string): string {
  if (!iso) return ''
  try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }
  catch { return '' }
}

function ToolBlock(props: { block: ContentBlock; result?: ContentBlock }) {
  const inp = () => props.block.input || {}
  const pres = createMemo(() => toolSummary(props.block.name || '', inp(), props.block.intent || ''))
  const diff = createMemo(() => extractUnifiedDiff(props.block.name || '', inp()))
  const cmd = () => pres().name === 'Bash' ? extractCommand(inp()) : ''
  const writeText = () => pres().name === 'Write' ? extractWriteContent(inp()) : ''
  const fp = () => extractFilePath(inp())

  const rawResult = () => {
    const c = props.result?.content
    if (typeof c === 'string') return c
    if (Array.isArray(c)) return c.filter((x: any) => x?.text).map((x: any) => x.text).join('\n')
    return ''
  }

  const icon = () => TOOL_ICONS[pres().name] || '⚙'
  const statusMark = () => props.result?.is_error ? '✗' : props.result ? '✓' : '●'
  const statusColor = () => props.result?.is_error ? 'var(--danger)' : props.result ? 'var(--accent)' : 'var(--warn)'

  return (
    <details class="tool-card">
      <summary>
        <span style={{ color: statusColor(), 'font-weight': '700' }}>{statusMark()}</span>
        <span style={{ 'font-weight': '600' }}>{icon()} {pres().name}</span>
        <span style={{ color: 'var(--text-muted)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{pres().summary}</span>
      </summary>
      <div class="tool-body">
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
        <Show when={!diff() && !cmd() && !writeText() && Object.keys(inp()).length > 0}>
          <pre class="tool-pre" style={{ color: 'var(--text-secondary)' }}>{JSON.stringify(inp(), null, 2).slice(0, 1500)}</pre>
        </Show>
        <Show when={rawResult()}>
          <div style={{ 'border-top': '1px solid var(--border)' }}>
            <div style={{ padding: '4px 10px', 'font-size': '10px', 'font-weight': '700', 'text-transform': 'uppercase', color: props.result?.is_error ? 'var(--danger)' : 'var(--text-muted)' }}>
              {props.result?.is_error ? 'error' : 'output'}
            </div>
            <div class="tool-pre" innerHTML={ansiToHtml(rawResult().slice(0, 3000) + (rawResult().length > 3000 ? '\n… (truncated)' : ''))} />
          </div>
        </Show>
      </div>
    </details>
  )
}

export function MessageView(props: {
  messages: ChatMessage[]
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onOpenFile: (path: string) => void
  liveStreamText?: string
}) {
  const [lightbox, setLightbox] = createSignal<string | null>(null)

  const resultsById = createMemo(() => {
    const map = new Map<string, ContentBlock>()
    for (const m of props.messages) {
      for (const b of m.content || []) {
        if (b.type === 'tool_result' && b.tool_use_id) map.set(b.tool_use_id, b)
      }
    }
    return map
  })

  function onMarkdownClick(e: MouseEvent) {
    const target = e.target as HTMLElement
    const img = target.closest('img') as HTMLImageElement | null
    if (img?.src) { setLightbox(img.src); return }
    const a = target.closest('a') as HTMLAnchorElement | null
    if (!a) return
    const local = a.getAttribute('data-local-file')
    if (local) { e.preventDefault(); props.onOpenFile(local); return }
    if (a.href && /^https?:\/\//i.test(a.href)) { a.target = '_blank'; a.rel = 'noopener noreferrer' }
  }

  const visibleMessages = createMemo(() =>
    props.messages.filter(m =>
      (m.content || []).some(b =>
        (b.type === 'text' && b.text?.trim()) ||
        (b.type === 'thinking' && b.thinking?.trim()) ||
        b.type === 'tool_use'
      )
    )
  )

  return (
    <div class="chat-column" onClick={onMarkdownClick}>
      <Show when={props.hasMore}>
        <button class="btn" style={{ 'align-self': 'center' }} disabled={props.loadingMore} onClick={props.onLoadMore}>
          {props.loadingMore ? 'Loading…' : 'Load earlier messages'}
        </button>
      </Show>

      <For each={visibleMessages()} fallback={<div style={{ padding: '48px 16px', 'text-align': 'center', color: 'var(--text-muted)' }}>Send a message to start the conversation.</div>}>{(msg) => (
        <div class={msg.role === 'user' ? 'msg-user' : 'msg-assistant'}>
          <For each={msg.content || []}>{(block) => (
            <>
              <Show when={block.type === 'text' && block.text}>
                <div class="markdown" innerHTML={renderMarkdown(block.text!)} />
              </Show>
              <Show when={block.type === 'thinking' && block.thinking}>
                <details class="tool-card" style={{ 'border-left-color': 'rgba(192,132,252,0.5)' }}>
                  <summary style={{ color: 'var(--purple)' }}>◉ Reasoning</summary>
                  <div class="tool-body" style={{ padding: '10px 12px', 'font-size': '12.5px', color: 'var(--text-secondary)' }}>
                    <div class="markdown" innerHTML={renderMarkdown(block.thinking!)} />
                  </div>
                </details>
              </Show>
              <Show when={block.type === 'tool_use'}>
                <ToolBlock block={block} result={block.id ? resultsById().get(block.id) : undefined} />
              </Show>
            </>
          )}</For>
          <Show when={msg.timestamp || msg.delivery}>
            <div class="msg-meta">
              {formatClock(msg.timestamp)}
              <Show when={msg.role === 'user' && msg.delivery}>
                <span
                  title={msg.delivery === 'delivered' ? 'Received by agent' : 'Sent to terminal'}
                  style={{
                    'margin-left': '5px',
                    color: msg.delivery === 'delivered' ? 'var(--accent)' : 'var(--text-muted)',
                    'font-weight': '700',
                  }}
                >
                  {msg.delivery === 'delivered' ? '✓✓' : '✓'}
                </span>
              </Show>
            </div>
          </Show>
        </div>
      )}</For>

      <Show when={props.liveStreamText}>
        <div class="msg-assistant">
          <div class="markdown" innerHTML={renderMarkdown(props.liveStreamText!)} />
        </div>
      </Show>

      <Show when={lightbox()}>{(src) => (
        <div class="modal-backdrop" onClick={() => setLightbox(null)}>
          <img src={src()} style={{ 'max-width': '95vw', 'max-height': '90vh', 'border-radius': '10px' }} />
        </div>
      )}</Show>
    </div>
  )
}
