import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { createTableView } from './MarkdownPreview'
import { Icon } from './Icon'
import type { ChatMessage, ContentBlock } from '../api'
import { isOptimisticMessage } from '../lib/delivery'
import { extractAttachments } from '../lib/attachments'
import { chatTimeline, type TimelineItem } from '../lib/chatTimeline'
import { createReadingPosition } from '../lib/readingPosition'
import { parseReplies, questionStates, type AnswerSender } from '../lib/questionReplies'
import { QuestionCard, QuestionJump } from './QuestionCard'
import type { HistoryStatus } from '../lib/useChatSession'
import { decodedFileTarget } from '../lib/linkTarget'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'
import { fileKind, pageUrl } from '../lib/path'
import type { InlineImageItem } from '../lib/mediaExtract'
import { ActivityGroup } from './ActivityGroup'
import { MessageBubble, imagesForMessage, isAgentNoticeMessage, plainMessageText } from './MessageBubble'
import { Lightbox } from './Lightbox'
import { AttachmentPdf } from './FilePreview'

export function MessageView(props: {
  sessionId: string
  agent?: string
  inAppFiles?: boolean
  onAnswer?: AnswerSender
  cwd?: string
  messages: ChatMessage[]
  hasMore: boolean
  embeddedError?: boolean
  historyStatus: HistoryStatus
  onRetry: () => void
  olderFailed: boolean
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
  const table = createTableView(handleClick)
  const [copiedId, setCopiedId] = createSignal<string | null>(null)
  const [nearBottom, setNearBottom] = createSignal(true)
  const [unseen, setUnseen] = createSignal(0)
  const openActivity = new Map<string, boolean>()
  const collapsedGalleries = new Map<string, boolean>()
  let scrollRef: HTMLDivElement | undefined
  let columnRef: HTMLDivElement | undefined
  let lastSession = ''
  let lastSent = ''
  let lastCount = 0
  let firstId: string | undefined
  const reading = createReadingPosition(following => {
    setNearBottom(following)
    if (following) setUnseen(0)
  })
  let paging: { id: string; top: number; height: number; scroll: number } | undefined

  function loadEarlier() {
    if (!scrollRef) return
    const el = scrollRef.querySelector<HTMLElement>('[data-message-id]')
    paging = {
      id: el?.dataset.messageId || '', top: el?.getBoundingClientRect().top || 0,
      height: scrollRef.scrollHeight, scroll: scrollRef.scrollTop,
    }
    props.onLoadMore()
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

  // Session metadata may arrive after the transcript or be refreshed independently.
  const agent = createMemo(() => props.agent)
  let timelineSession = ''
  const timeline = createMemo<TimelineItem[]>(previous => {
    const same = props.sessionId === timelineSession
    timelineSession = props.sessionId
    return chatTimeline(props.messages, agent(), resultsById(), same ? previous : [])
  }, [])
  const states = createMemo(() => questionStates(timeline()))
  const candidateRows = createMemo(() => props.promptsOnly
    ? timeline().filter(item => item.kind === 'message' && item.msg.role === 'user' && !isAgentNoticeMessage(item.msg))
    : timeline())
  // Paint a new page in one go so a late equation or code block cannot push
  // a reply out from under the reader. Keep the existing page while paging.
  const formatting = createMemo(() => {
    let waiting = false
    for (const item of candidateRows()) {
      if (item.kind !== 'message' || item.questions) continue
      for (const block of item.msg.content) {
        if (block.type !== 'text' || !block.text || !/[$`~]/.test(block.text)) continue
        if (renderMarkdown(extractAttachments(block.text).cleanText) === undefined) waiting = true
      }
    }
    return waiting
  })
  let lastPage = ''
  const visibleTimeline = createMemo<TimelineItem[]>(previous => {
    if (formatting()) return lastPage === props.sessionId ? previous : []
    lastPage = props.sessionId
    return candidateRows()
  }, [])
  const streamHtml = createMemo<string>(previous => props.liveStreamText ? renderMarkdown(props.liveStreamText) ?? previous : '', '')
  // The last activity keeps growing with each tool call. Update its steps in
  // place so a gallery or an expanded step stays open throughout the turn.
  const activityId = (key: string) => props.sessionId + ':' + key
  const rowsToRender = createMemo(() => visibleTimeline().map(item => item.kind === 'activity' ? activityId(item.key) : item))
  const answering = () => !!document.activeElement?.closest('.codex-questions')

  function openLightbox(images: InlineImageItem[], index = 0) {
    if (images.length) setLightbox({ images, index: Math.max(0, Math.min(index, images.length - 1)) })
  }

  function scrollToBottom(smooth = false) {
    if (scrollRef) reading.bottom(scrollRef, smooth)
  }

  function jumpToMessage(uuid: string) {
    if (!props.promptsOnly && !scrollRef?.querySelector('[data-message-id="' + CSS.escape(uuid) + '"]')) return false
    reading.pause()
    props.onExitPromptsOnly?.()
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = scrollRef?.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(uuid) + '"]')
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      el.classList.remove('msg-jump-hl')
      void el.offsetWidth
      el.classList.add('msg-jump-hl')
    }))
    return true
  }

  function handleScroll() {
    return !paging && scrollRef && columnRef && reading.update(scrollRef, columnRef)
  }

  function stillFollowing() {
    return handleScroll() && !props.promptsOnly && !answering()
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && pdfModal()) { e.preventDefault(); setPdfModal(null) }
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('selectionchange', handleScroll)
    const grown = new ResizeObserver(() => {
      if (stillFollowing()) scrollToBottom(false)
    })
    if (columnRef) grown.observe(columnRef)
    if (scrollRef) grown.observe(scrollRef)
    onCleanup(() => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('selectionchange', handleScroll)
      grown.disconnect()
    })
  })

  createEffect(() => {
    if (formatting()) return
    const sid = props.sessionId
    const count = timeline().length
    const streamLen = streamHtml().length
    const rows = props.messages
    const cwd = props.cwd
    const earlier = firstId && rows[0]?.uuid !== firstId && rows.some(m => m.uuid === firstId)
    firstId = rows[0]?.uuid
    if (props.olderFailed || props.historyStatus !== 'ready') paging = undefined
    queueMicrotask(() => {
      if (scrollRef) enhanceMarkdownDom(scrollRef, table.expand, { inlineImages: false, cwd })
      if (sid !== lastSession) {
        lastSession = sid
        paging = undefined
        lastCount = count
        openActivity.clear()
        collapsedGalleries.clear()
        scrollToBottom(false)
        return
      }
      const delta = count - lastCount
      lastCount = count
      // Show what was just sent, even from further up. An answer to a question
      // card stays with its card.
      const newest = rows.at(-1)
      if (newest && isOptimisticMessage(newest) && newest.uuid !== lastSent && !parseReplies(newest.content[0]?.text || '')) {
        lastSent = newest.uuid
        paging = undefined
        scrollToBottom(false)
        return
      }
      if (earlier && paging && scrollRef) {
        const anchor = paging.id && scrollRef.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(paging.id) + '"]')
        scrollRef.scrollTop = anchor ? scrollRef.scrollTop + anchor.getBoundingClientRect().top - paging.top
          : paging.scroll + scrollRef.scrollHeight - paging.height
        paging = undefined
        reading.pause()
        handleScroll()
        return
      }
      if (stillFollowing()) scrollToBottom(false)
      else if (!earlier && (delta > 0 || streamLen > 0)) { if (delta > 0) setUnseen(u => u + delta) }
    })
  })

  function openResolvedPath(rawPath: string, line?: number) {
    if (!props.inAppFiles && fileKind(rawPath) === 'html') {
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
      openLightbox([{ src: img.src, label: img.alt || 'image' }])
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
      const resolved = isRel && props.cwd ? decodedFileTarget(localPath, props.cwd) : null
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
      <Show when={props.historyStatus === 'error' && props.embeddedError !== false}>
        <div class="history-retry" role="status">
          <span>Couldn’t load chat history. Retrying…</span>
          <button type="button" class="btn" onClick={props.onRetry}>Retry now</button>
        </div>
      </Show>
      <Show when={props.promptsOnly}>
        <div class="prompts-only-bar" data-testid="prompts-only-bar">
          <span><Icon name="message" size={14}/>Prompts only · {visibleTimeline().length} {visibleTimeline().length === 1 ? 'prompt' : 'prompts'}</span>
          <button type="button" class="btn prompts-only-exit" onClick={() => props.onExitPromptsOnly?.()}>Show all</button>
        </div>
      </Show>
      <QuestionJump states={states()} enabled={!!props.onAnswer}/>
      <div class="scroll-body" ref={scrollRef} onScroll={handleScroll}>
        <div class="chat-column" ref={columnRef} onClick={handleClick}>
          <Show when={props.hasMore}>
            <button class="btn" style={{ 'align-self': 'center' }} disabled={props.loadingMore || props.historyStatus === 'refreshing'} onClick={loadEarlier}>
              {props.loadingMore ? 'Loading…' : props.olderFailed ? 'Retry earlier messages' : 'Load earlier messages'}
            </button>
          </Show>

          <For each={rowsToRender()} fallback={<div class="history-empty" role="status">
            {props.historyStatus === 'error' ? '' : props.historyStatus !== 'ready' || formatting() || props.loadingMore
              ? 'Loading messages…' : props.promptsOnly ? 'No prompts on this page.' : props.hasMore ? 'Earlier messages are available.' : 'Send a message to start the conversation.'}
          </div>}>{(item, at) => {
            if (typeof item === 'string') {
              const steps = createMemo(() => {
                const row = visibleTimeline()[at()]
                return row?.kind === 'activity' && activityId(row.key) === item ? row.messages : []
              })
              // The reply below may show the same picture the agent just opened.
              const shownNext = createMemo(() => {
                const next = visibleTimeline()[at() + 1]
                return next?.kind === 'message' && next.msg.role === 'assistant' ? imagesForMessage(next.msg, resultsById(), props.cwd) : []
              })
              return (
                <ActivityGroup
                  sessionId={props.sessionId}
                  groupKey={item}
                  messages={steps()}
                  resultsById={resultsById()}
                  open={openActivity.get(item) || false}
                  onToggle={o => openActivity.set(item, o)}
                  cwd={props.cwd}
                  excludeImages={shownNext()}
                  galleryCollapsed={collapsedGalleries.get(item) || false}
                  onToggleGallery={c => collapsedGalleries.set(item, c)}
                  onOpenLightbox={openLightbox}
                  onOpenFile={openResolvedPath}
                />
              )
            }
            const msg = item.msg
            return (
              <MessageBubble
                sessionId={props.sessionId}
                msg={msg} note={item.note} onJump={jumpToMessage} canReply={!!props.onAnswer}
                last={at() === visibleTimeline().length - 1}
                hasCard={!!item.questions}
                card={<QuestionCard sessionId={props.sessionId} callId={item.key}
                  questions={item.questions || []} states={states().get(item.key) || []} send={props.onAnswer}/>}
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
                onViewReply={props.promptsOnly ? () => jumpToMessage(msg.uuid) : undefined}
              />
            )
          }}</For>

          <Show when={!props.promptsOnly && props.liveStreamText}>
            <div class="msg-assistant">
              <div class="markdown" innerHTML={streamHtml()} />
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
        <button class="jump-bottom-btn" aria-label="Jump to bottom" onClick={() => scrollToBottom(true)}>
          <Icon name="down" size={18}/><Show when={unseen() > 0}>{unseen()} new</Show>
        </button>
      </Show>

      <table.Dialog/>

      <Show when={pdfModal()}>{(pdf) => (
        <AttachmentPdf src={pdf().src} name={pdf().name} close={() => setPdfModal(null)}/>
      )}</Show>

      <Show when={lightbox()} keyed>{(shown) => (
        <Lightbox images={shown.images} initialIndex={shown.index} onClose={() => setLightbox(null)} />
      )}</Show>
    </div>
  )
}
