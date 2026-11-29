import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import type { ChatMessage, ContentBlock } from '../api'
import { extractAttachments } from '../lib/attachments'
import { ansiToHtml, enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'
import { fileUrl } from '../lib/path'
import { TOOL_ICONS, extractCommand, extractFilePath, extractUnifiedDiff, extractWriteContent, toolSummary } from '../lib/tools'

function formatClock(iso?: string): string {
  if (!iso) return ''
  try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }
  catch { return '' }
}

function plainMessageText(msg: ChatMessage): string {
  return (msg.content || [])
    .filter(b => b.type === 'text' && b.text)
    .map(b => extractAttachments(b.text!).cleanText)
    .filter(Boolean)
    .join('\n\n')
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
        <span style={{ color: statusColor(), 'font-weight': '700', 'flex-shrink': '0' }}>{statusMark()}</span>
        <span style={{ 'font-weight': '600', 'white-space': 'nowrap', 'flex-shrink': '0' }}>{icon()} {pres().name}</span>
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

function TextWithAttachments(props: { text: string; onLightbox: (src: string) => void; onOpenFile: (path: string) => void }) {
  const parsed = createMemo(() => extractAttachments(props.text))
  return (
    <>
      <Show when={parsed().images.length > 0 || parsed().files.length > 0}>
        <div class="msg-attachments">
          <For each={parsed().images}>{(imgPath) => (
            <img class="msg-img" src={fileUrl(imgPath)} alt={imgPath.split('/').pop() || 'image'} loading="lazy"
              onClick={() => props.onLightbox(fileUrl(imgPath))} />
          )}</For>
          <For each={parsed().files}>{(f) => (
            <button class="chip" style={{ cursor: 'pointer' }} onClick={() => props.onOpenFile(f.path)}>
              📎 {f.name}
            </button>
          )}</For>
        </div>
      </Show>
      <Show when={parsed().cleanText}>
        <div class="markdown" innerHTML={renderMarkdown(parsed().cleanText)} />
      </Show>
    </>
  )
}

export function MessageView(props: {
  sessionId: string
  messages: ChatMessage[]
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onOpenFile: (path: string) => void
  liveStreamText?: string
  working?: boolean
}) {
  const [lightbox, setLightbox] = createSignal<string | null>(null)
  const [expandedTable, setExpandedTable] = createSignal<string | null>(null)
  const [copiedId, setCopiedId] = createSignal<string | null>(null)
  const [nearBottom, setNearBottom] = createSignal(true)
  const [unseen, setUnseen] = createSignal(0)
  let scrollRef: HTMLDivElement | undefined
  let lastSession = ''
  let lastCount = 0

  const resultsById = createMemo(() => {
    const map = new Map<string, ContentBlock>()
    for (const msg of props.messages) {
      for (const b of msg.content || []) {
        if (b.type === 'tool_result' && b.tool_use_id) map.set(b.tool_use_id, b)
      }
    }
    return map
  })

  const visibleMessages = createMemo(() =>
    props.messages.filter(m =>
      (m.content || []).some(b =>
        (b.type === 'text' && b.text?.trim()) ||
        (b.type === 'thinking' && b.thinking?.trim()) ||
        b.type === 'tool_use',
      ),
    ),
  )

  function scrollToBottom(smooth = false) {
    if (!scrollRef) return
    scrollRef.scrollTo({ top: scrollRef.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setNearBottom(true)
    setUnseen(0)
  }

  function handleScroll() {
    if (!scrollRef) return
    const dist = scrollRef.scrollHeight - scrollRef.scrollTop - scrollRef.clientHeight
    const close = dist < 140
    setNearBottom(close)
    if (close) setUnseen(0)
  }

  createEffect(() => {
    const sid = props.sessionId
    const count = props.messages.length
    const streamLen = (props.liveStreamText || '').length
    queueMicrotask(() => {
      if (scrollRef) enhanceMarkdownDom(scrollRef, setExpandedTable)
      if (sid !== lastSession) {
        lastSession = sid
        lastCount = count
        scrollToBottom(false)
        return
      }
      const delta = count - lastCount
      lastCount = count
      if (nearBottom()) {
        scrollToBottom(false)
      } else if (delta > 0 || streamLen > 0) {
        if (delta > 0) setUnseen(u => u + delta)
      }
    })
  })

  function handleClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null
    if (!target) return
    const copyBtn = target.closest('.code-copy-btn') as HTMLButtonElement | null
    if (copyBtn) {
      const code = copyBtn.parentElement?.querySelector('code')?.textContent || ''
      void navigator.clipboard?.writeText(code).then(() => {
        copyBtn.textContent = 'Copied!'
        setTimeout(() => { copyBtn.textContent = 'Copy' }, 1400)
      }).catch(() => {})
      return
    }
    if (target.tagName === 'IMG' && target.closest('.markdown')) {
      setLightbox((target as HTMLImageElement).src)
      return
    }
    const link = target.closest('a') as HTMLAnchorElement | null
    if (link) {
      const localPath = link.getAttribute('data-local-file')
      if (localPath) {
        e.preventDefault()
        props.onOpenFile(localPath)
        return
      }
      const href = link.getAttribute('href') || ''
      if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/v3/api/') && !href.startsWith('/api/')) {
        e.preventDefault()
        props.onOpenFile(href)
      }
    }
  }

  async function copyMessage(msg: ChatMessage) {
    const text = plainMessageText(msg)
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
      setCopiedId(msg.uuid)
      setTimeout(() => { if (copiedId() === msg.uuid) setCopiedId(null) }, 1400)
    } catch {}
  }

  return (
    <div class="msg-wrap">
      <div class="scroll-body" ref={scrollRef} onScroll={handleScroll}>
        <div class="chat-column" onClick={handleClick}>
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
                    <TextWithAttachments text={block.text!} onLightbox={setLightbox} onOpenFile={props.onOpenFile} />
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

              <Show when={msg.role === 'user' || plainMessageText(msg)}>
                <div class="msg-meta">
                  <Show when={msg.timestamp}><span>{formatClock(msg.timestamp)}</span></Show>
                  <Show when={msg.role === 'user' && msg.delivery}>
                    <span
                      title={msg.delivery === 'delivered' ? 'Received by agent' : 'Sent to terminal'}
                      style={{ color: msg.delivery === 'delivered' ? 'var(--accent)' : 'var(--text-muted)', 'font-weight': '700' }}
                    >
                      {msg.delivery === 'delivered' ? '✓✓' : '✓'}
                    </span>
                  </Show>
                  <Show when={plainMessageText(msg)}>
                    <span class="msg-actions">
                      <button class="msg-act-btn" title="Copy message" onClick={() => void copyMessage(msg)}>
                        {copiedId() === msg.uuid ? 'Copied' : 'Copy'}
                      </button>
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

          <Show when={props.working && !props.liveStreamText}>
            <div class="working-pill" aria-label="Agent working">
              <span class="working-dot" /><span class="working-dot" /><span class="working-dot" />
              <span>Working…</span>
            </div>
          </Show>
        </div>
      </div>

      <Show when={!nearBottom()}>
        <button class="jump-bottom-btn" aria-label="Jump to bottom" onClick={() => scrollToBottom(true)}>
          ↓ {unseen() > 0 ? `${unseen()} new` : ''}
        </button>
      </Show>

      <Show when={expandedTable()}>{(html) => (
        <div class="md-table-modal" role="dialog" aria-modal="true" aria-label="Expanded table">
          <div class="md-table-modal-bar">
            <span>Table</span>
            <button class="btn btn-ghost" style={{ 'font-size': '20px', padding: '2px 10px' }} onClick={() => setExpandedTable(null)}>×</button>
          </div>
          <div class="md-table-modal-body" onClick={handleClick} innerHTML={html()} />
        </div>
      )}</Show>

      <Show when={lightbox()}>{(src) => (
        <div class="modal-backdrop" onClick={() => setLightbox(null)}>
          <img src={src()} style={{ 'max-width': '95vw', 'max-height': '90vh', 'border-radius': '10px' }} />
        </div>
      )}</Show>
    </div>
  )
}
