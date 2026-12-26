import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import type { ChatMessage, ContentBlock } from '../api'
import { linkTarget } from '../lib/linkTarget'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'
import type { InlineImageItem } from '../lib/mediaExtract'
import { fileKind, pageUrl } from '../lib/path'
import { ActivityGroup } from './ActivityGroup'
import { Lightbox } from './Lightbox'
import { MessageBubble, imagesForMessage, isAgentNoticeMessage, plainMessageText } from './MessageBubble'

function isTraceOnlyMessage(msg: ChatMessage): boolean {
  if (msg.role !== 'assistant') return false
  const blocks = msg.content || []
  const hasVisibleText = blocks.some(b => b.type === 'text' && b.text?.trim())
  const hasTrace = blocks.some(b => (b.type === 'thinking' && b.thinking?.trim()) || b.type === 'tool_use')
  return hasTrace && !hasVisibleText
}

type TimelineItem =
  | { kind: 'activity'; key: string; messages: ChatMessage[] }
  | { kind: 'message'; key: string; msg: ChatMessage }

export function MessageView(props: {
  sessionId: string
  cwd?: string
  messages: ChatMessage[]
  hasMore: boolean
  loading?: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onOpenFile: (path: string, line?: number) => void
  liveStreamText?: string
  working?: boolean
  activeToolIntent?: string | null
  promptsOnly?: boolean
  onExitPromptsOnly?: () => void
}) {
  const [lightbox, setLightbox] = createSignal<{ images: InlineImageItem[]; index: number } | null>(null)
  const [pdfModal, setPdfModal] = createSignal<{ src: string; name: string } | null>(null)
  const [expandedTable, setExpandedTable] = createSignal<{ html: string; trigger: HTMLButtonElement | null } | null>(null)
  const [copiedId, setCopiedId] = createSignal<string | null>(null)
  const [nearBottom, setNearBottom] = createSignal(true)
  const [unseen, setUnseen] = createSignal(0)
  const openActivity = new Map<string, boolean>()
  const collapsedGalleries = new Map<string, boolean>()
  let scrollRef: HTMLDivElement | undefined
  let columnRef: HTMLDivElement | undefined
  let tableCloseBtn: HTMLButtonElement | undefined
  let lastSession = ''
  let lastCount = 0
  let lastTailUuid = ''
  let pinned = true
  let lastScrollTop = 0
  let programmaticScrollUntil = 0

  function openLightbox(images: InlineImageItem[], index = 0) {
    if (!images.length) return
    setLightbox({ images, index: Math.max(0, Math.min(index, images.length - 1)) })
  }

  const resultsById = createMemo(() => {
    const map = new Map<string, ContentBlock>()
    for (const msg of props.messages) {
      for (const b of msg.content || []) {
        if (b.type === 'tool_result' && b.tool_use_id) map.set(b.tool_use_id, b)
      }
    }
    return map
  })

  const timeline = createMemo<TimelineItem[]>(() => {
    const visible = props.messages.filter(m =>
      (m.content || []).some(b =>
        (b.type === 'text' && b.text?.trim()) ||
        (b.type === 'thinking' && b.thinking?.trim()) ||
        b.type === 'tool_use',
      ),
    )
    const items: TimelineItem[] = []
    let traceBuf: ChatMessage[] = []
    const flushTrace = () => {
      if (!traceBuf.length) return
      items.push({ kind: 'activity', key: `act:${traceBuf[0].uuid}`, messages: traceBuf })
      traceBuf = []
    }
    for (const msg of visible) {
      if (isTraceOnlyMessage(msg)) {
        traceBuf.push(msg)
      } else {
        flushTrace()
        items.push({ kind: 'message', key: msg.uuid, msg })
      }
    }
    flushTrace()
    return items
  })

  const visibleTimeline = createMemo<TimelineItem[]>(() => {
    if (!props.promptsOnly) return timeline()
    return timeline().filter(
      item => item.kind === 'message' && item.msg.role === 'user' && !isAgentNoticeMessage(item.msg),
    )
  })

  function scrollToBottom(smooth = false) {
    if (!scrollRef) return
    pinned = true
    setNearBottom(true)
    setUnseen(0)
    programmaticScrollUntil = performance.now() + (smooth ? 420 : 100)
    if (smooth) scrollRef.scrollTo({ top: scrollRef.scrollHeight, behavior: 'smooth' })
    else scrollRef.scrollTop = scrollRef.scrollHeight
    lastScrollTop = scrollRef.scrollTop
  }

  function jumpToMessage(uuid: string) {
    pinned = false
    setNearBottom(false)
    props.onExitPromptsOnly?.()
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = scrollRef?.querySelector(`[data-msg-uuid="${CSS.escape(uuid)}"]`) as HTMLElement | null
        if (!el) return
        programmaticScrollUntil = performance.now() + 450
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        el.classList.remove('msg-jump-hl')
        void el.offsetWidth
        el.classList.add('msg-jump-hl')
      })
    })
  }

  function handleScroll() {
    if (!scrollRef) return
    const top = scrollRef.scrollTop
    const dist = scrollRef.scrollHeight - top - scrollRef.clientHeight
    if (dist < 180) {
      pinned = true
      setNearBottom(true)
      setUnseen(0)
    } else if (performance.now() > programmaticScrollUntil) {
      if (top < lastScrollTop - 4 || !pinned) {
        pinned = false
        setNearBottom(false)
      }
    }
    lastScrollTop = top
  }

  function closeTableModal() {
    const trig = expandedTable()?.trigger
    setExpandedTable(null)
    queueMicrotask(() => trig?.focus())
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (expandedTable()) { e.preventDefault(); closeTableModal() }
        else if (pdfModal()) { e.preventDefault(); setPdfModal(null) }
      }
    }
    window.addEventListener('keydown', onKey)
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined' && columnRef) {
      ro = new ResizeObserver(() => {
        if (pinned && !props.promptsOnly) scrollToBottom(false)
      })
      ro.observe(columnRef)
    }
    onCleanup(() => {
      window.removeEventListener('keydown', onKey)
      ro?.disconnect()
    })
  })

  createEffect(() => {
    if (expandedTable()) queueMicrotask(() => tableCloseBtn?.focus())
  })

  createEffect(() => {
    const sid = props.sessionId, list = props.messages, count = list.length, streamLen = (props.liveStreamText || '').length
    const cwd = props.cwd, onlyPrompts = Boolean(props.promptsOnly)
    queueMicrotask(() => {
      if (scrollRef) {
        enhanceMarkdownDom(
          scrollRef,
          (html, trigger) => setExpandedTable({ html, trigger }),
          { inlineImages: false, cwd },
        )
      }
      if (sid !== lastSession) {
        lastSession = sid
        lastCount = count
        lastTailUuid = count > 0 ? list[count - 1].uuid : ''
        openActivity.clear()
        collapsedGalleries.clear()
        scrollToBottom(false)
        return
      }
      const prevTailUuid = lastTailUuid
      const nextTailUuid = count > 0 ? list[count - 1].uuid : ''
      let appendedCount = 0
      if (count > 0 && nextTailUuid !== prevTailUuid) {
        if (!prevTailUuid) {
          appendedCount = count
        } else {
          const prevIdx = list.findIndex(m => m.uuid === prevTailUuid)
          appendedCount = prevIdx >= 0 ? (count - 1 - prevIdx) : Math.max(0, count - lastCount)
        }
      }
      lastCount = count
      lastTailUuid = nextTailUuid
      const newest = appendedCount > 0 ? list[count - 1] : null
      const userSentNew = Boolean(newest && newest.role === 'user' && !isAgentNoticeMessage(newest))
      if (userSentNew || (pinned && !onlyPrompts)) scrollToBottom(false)
      else if (appendedCount > 0) setUnseen(u => u + appendedCount)
    })
  })

  function openResolvedPath(rawPath: string, line?: number) {
    if (fileKind(rawPath) === 'html') {
      window.open(pageUrl(rawPath), '_blank', 'noopener')
      return
    }
    props.onOpenFile(rawPath, line)
  }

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
      const img = target as HTMLImageElement
      openLightbox([{ src: img.src, label: img.alt || 'image' }], 0)
      return
    }
    const link = target.closest('a') as HTMLAnchorElement | null
    if (!link) return
    const anchorHash = link.getAttribute('data-anchor-hash')
    if (anchorHash) {
      e.preventDefault()
      const el = scrollRef?.querySelector(`[id="${CSS.escape(anchorHash)}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    const localPath = link.getAttribute('data-local-file')
    if (localPath) {
      e.preventDefault()
      const isRel = link.getAttribute('data-local-relative') === '1'
      const resolved = isRel && props.cwd ? linkTarget(localPath, props.cwd) : null
      const finalPath = resolved?.kind === 'file' ? resolved.path : localPath
      const lineNum = Number(link.getAttribute('data-local-line') || '') || undefined
      openResolvedPath(finalPath, lineNum)
      return
    }
    const href = link.getAttribute('href') || ''
    if (href.startsWith('#')) {
      e.preventDefault()
      const el = scrollRef?.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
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
      <Show when={props.promptsOnly}>
        <div class="prompts-only-bar" data-testid="prompts-only-bar">
          <span>💬 Prompts only · {visibleTimeline().length} {visibleTimeline().length === 1 ? 'prompt' : 'prompts'}</span>
          <button type="button" class="btn prompts-only-exit" onClick={() => props.onExitPromptsOnly?.()}>
            Show all
          </button>
        </div>
      </Show>
      <div class="scroll-body" ref={scrollRef} onScroll={handleScroll}>
        <div class="chat-column" ref={columnRef} onClick={handleClick}>
          <Show when={props.hasMore}>
            <button class="btn" style={{ 'align-self': 'center' }} disabled={props.loadingMore} onClick={props.onLoadMore}>
              {props.loadingMore ? 'Loading…' : 'Load earlier messages'}
            </button>
          </Show>

          <For each={visibleTimeline()} fallback={<div style={{ padding: '48px 16px', 'text-align': 'center', color: 'var(--text-muted)' }}>{props.loading ? 'Loading messages…' : props.promptsOnly ? 'No prompts in this conversation yet.' : 'Send a message to start the conversation.'}</div>}>{(item, idx) => {
            if (item.kind === 'activity') {
              const nextItem = () => visibleTimeline()[idx() + 1]
              const exclude = createMemo(() => {
                const n = nextItem()
                return n && n.kind === 'message' && n.msg.role === 'assistant'
                  ? imagesForMessage(n.msg, resultsById(), props.cwd)
                  : []
              })
              return (
                <ActivityGroup
                  groupKey={item.key}
                  messages={item.messages}
                  resultsById={resultsById()}
                  cwd={props.cwd}
                  open={openActivity.get(item.key) || false}
                  onToggle={o => openActivity.set(item.key, o)}
                  excludeImages={exclude()}
                  galleryCollapsed={collapsedGalleries.get(item.key) || false}
                  onToggleGallery={c => collapsedGalleries.set(item.key, c)}
                  onOpenLightbox={openLightbox}
                  onOpenFile={openResolvedPath}
                />
              )
            }
            const msg = item.msg
            return (
              <MessageBubble
                msg={msg}
                cwd={props.cwd}
                resultsById={resultsById()}
                galleryCollapsed={collapsedGalleries.get(msg.uuid) || false}
                onToggleGallery={c => collapsedGalleries.set(msg.uuid, c)}
                copied={copiedId() === msg.uuid}
                onCopy={() => void copyMessage(msg)}
                onOpenLightbox={openLightbox}
                onPdf={(src, name) => setPdfModal({ src, name })}
                onOpenFile={openResolvedPath}
                promptsOnly={props.promptsOnly}
                onJump={id => {
                  if (!scrollRef?.querySelector('[data-msg-uuid="' + CSS.escape(id) + '"]')) return false
                  jumpToMessage(id)
                  return true
                }}
                onViewReply={props.promptsOnly ? () => jumpToMessage(msg.uuid) : undefined}
              />
            )
          }}</For>

          <Show when={!props.promptsOnly && props.liveStreamText}>
            <div class="msg-assistant">
              <div class="markdown" innerHTML={renderMarkdown(props.liveStreamText!)} />
            </div>
          </Show>

          <Show when={!props.promptsOnly && props.working && !props.liveStreamText}>
            <div class="working-pill" aria-label="Agent working">
              <span class="working-dot" /><span class="working-dot" /><span class="working-dot" />
              <span>{props.activeToolIntent ? `${props.activeToolIntent}…` : 'Working…'}</span>
            </div>
          </Show>
        </div>
      </div>

      <Show when={!nearBottom()}>
        <button class={`jump-bottom-btn ${unseen() > 0 ? 'has-unseen' : ''}`} aria-label="Jump to bottom" onClick={() => scrollToBottom(true)}>
          ↓ {unseen() > 0 ? `${unseen()} new` : 'Bottom'}
        </button>
      </Show>

      <Show when={expandedTable()} keyed>{(modal) => (
        <div class="md-table-modal" role="dialog" aria-modal="true" aria-label="Expanded table">
          <div class="md-table-modal-bar">
            <span>Table</span>
            <button ref={tableCloseBtn} class="btn btn-ghost" aria-label="Close expanded table" style={{ 'font-size': '20px', padding: '2px 10px' }} onClick={closeTableModal}>×</button>
          </div>
          <div class="md-table-modal-body" onClick={handleClick} innerHTML={modal.html} />
        </div>
      )}</Show>

      <Show when={pdfModal()} keyed>{(pdf) => (
        <div class="md-table-modal" role="dialog" aria-modal="true" aria-label={pdf.name}>
          <div class="md-table-modal-bar">
            <span style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{pdf.name}</span>
            <div style={{ display: 'flex', gap: '6px' }}>
              <a class="btn" href={pdf.src} target="_blank" rel="noopener">Open ↗</a>
              <button class="btn btn-ghost" aria-label="Close PDF" style={{ 'font-size': '20px', padding: '2px 10px' }} onClick={() => setPdfModal(null)}>×</button>
            </div>
          </div>
          <iframe src={pdf.src} style={{ flex: '1', border: 'none', width: '100%' }} />
        </div>
      )}</Show>

      <Show when={lightbox()} keyed>{(lb) => (
        <Lightbox images={lb.images} initialIndex={lb.index} onClose={() => setLightbox(null)} />
      )}</Show>
    </div>
  )
}
