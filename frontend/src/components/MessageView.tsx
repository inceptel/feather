import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import type { ChatMessage, ContentBlock } from '../api'
import { agentNotice } from '../lib/agentNotice'
import { extractAttachments } from '../lib/attachments'
import { chatTimeline, type TimelineItem } from '../lib/chatTimeline'
import { questionStates, type AnswerSender } from '../lib/questionReplies'
import { QuestionCard, QuestionJump } from './QuestionCard'
import type { HistoryStatus } from '../lib/useChatSession'
import { linkTarget } from '../lib/linkTarget'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'
import { fileKind, pageUrl } from '../lib/path'
import { ActivityGroup, ToolBlock } from './ActivityGroup'
import { TextWithAttachments } from './TextWithAttachments'
import { Lightbox } from './Lightbox'
import { AttachmentPdf } from './FilePreview'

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
}) {
  const [lightbox, setLightbox] = createSignal<string | null>(null)
  const [pdfModal, setPdfModal] = createSignal<{ src: string; name: string } | null>(null)
  const [expandedTable, setExpandedTable] = createSignal<{ html: string; trigger: HTMLButtonElement | null } | null>(null)
  const [copiedId, setCopiedId] = createSignal<string | null>(null)
  const [nearBottom, setNearBottom] = createSignal(true)
  const [unseen, setUnseen] = createSignal(0)
  const openActivity = new Map<string, boolean>()
  let scrollRef: HTMLDivElement | undefined
  let tableCloseBtn: HTMLButtonElement | undefined
  let lastSession = ''
  let lastQuickSend = ''
  let lastCount = 0
  let firstId: string | undefined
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
    onCleanup(() => window.removeEventListener('keydown', onKey))
  })

  createEffect(() => {
    if (expandedTable()) queueMicrotask(() => tableCloseBtn?.focus())
  })

  createEffect(() => {
    const sid = props.sessionId
    const count = timeline().length
    const streamLen = (props.liveStreamText || '').length
    const rows = props.messages
    const earlier = firstId && rows[0]?.uuid !== firstId && rows.some(m => m.uuid === firstId)
    firstId = rows[0]?.uuid
    if (props.olderFailed || props.historyStatus !== 'ready') paging = undefined
    queueMicrotask(() => {
      if (scrollRef) enhanceMarkdownDom(scrollRef, (html, trigger) => setExpandedTable({ html, trigger }))
      if (sid !== lastSession) {
        lastSession = sid
        setNearBottom(true)
        setUnseen(0)
        paging = undefined
        lastCount = count
        openActivity.clear()
        scrollToBottom(false)
        return
      }
      const delta = count - lastCount
      lastCount = count
      const newest = rows.at(-1)?.uuid
      if (newest?.startsWith('opt-quick-') && newest !== lastQuickSend) {
        lastQuickSend = newest
        paging = undefined
        scrollToBottom(false)
        return
      }
      if (earlier && paging && scrollRef) {
        const anchor = paging.id && scrollRef.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(paging.id) + '"]')
        scrollRef.scrollTop = anchor ? scrollRef.scrollTop + anchor.getBoundingClientRect().top - paging.top
          : paging.scroll + scrollRef.scrollHeight - paging.height
        paging = undefined
        handleScroll()
        return
      }
      if (nearBottom() && !document.activeElement?.closest('.codex-questions')) scrollToBottom(false)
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
      setLightbox((target as HTMLImageElement).src)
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

  function noticeFor(msg: ChatMessage) {
    if (msg.role !== 'user') return null
    const textBlocks = (msg.content || []).filter(b => b.type === 'text' && b.text)
    if (!textBlocks.length) return null
    return agentNotice(textBlocks.map(b => b.text!).join('\n'))
  }

  return (
    <div class="msg-wrap">
      <Show when={props.historyStatus === 'error' && props.embeddedError !== false}>
        <div class="history-retry" role="status">
          <span>Couldn’t load chat history. Retrying…</span>
          <button type="button" class="btn" onClick={props.onRetry}>Retry now</button>
        </div>
      </Show>
      <QuestionJump states={states()} enabled={!!props.onAnswer}/>
      <div class="scroll-body" ref={scrollRef} onScroll={handleScroll}>
        <div class="chat-column" onClick={handleClick}>
          <Show when={props.hasMore}>
            <button class="btn" style={{ 'align-self': 'center' }} disabled={props.loadingMore || props.historyStatus === 'refreshing'} onClick={loadEarlier}>
              {props.loadingMore ? 'Loading…' : props.olderFailed ? 'Retry earlier messages' : 'Load earlier messages'}
            </button>
          </Show>

          <For each={timeline()} fallback={<div class="history-empty" role="status">
            {props.historyStatus === 'error' ? '' : props.historyStatus !== 'ready' || props.loadingMore
              ? 'Loading messages…' : props.hasMore ? 'Earlier messages are available.' : 'Send a message to start the conversation.'}
          </div>}>{(item) => {
            if (item.kind === 'activity') {
              return (
                <ActivityGroup
                  sessionId={props.sessionId}
                  groupKey={item.key}
                  messages={item.messages}
                  resultsById={resultsById()}
                  open={openActivity.get(item.key) || false}
                  onToggle={o => openActivity.set(item.key, o)}
                  onLightbox={setLightbox}
                  onOpenFile={openResolvedPath}
                />
              )
            }
            const msg = item.msg
            const notice = noticeFor(msg)
            if (notice) {
              return (
                <details data-message-id={msg.uuid} class="agent-notice">
                  <summary>
                    <span>{notice.icon}</span>
                    <span>{notice.label}</span>
                    <Show when={msg.timestamp}><span class="agent-notice-time">{formatClock(msg.timestamp)}</span></Show>
                  </summary>
                  <div class="agent-notice-body">
                    <div class="markdown" innerHTML={renderMarkdown(notice.body)} />
                  </div>
                </details>
              )
            }
            return (
              <div data-message-id={msg.uuid} class={msg.role === 'user' ? 'msg-user' : 'msg-assistant'}>
                <Show when={item.questions}>{questions => (
                  <QuestionCard sessionId={props.sessionId} callId={item.key}
                    questions={questions()} states={states().get(item.key) || []} send={props.onAnswer}/>
                )}</Show>
                <For each={item.questions ? [] : msg.content || []}>{(block) => (
                  <>
                    <Show when={block.type === 'text' && block.text}>
                      <TextWithAttachments
                        text={block.text!}
                        onLightbox={setLightbox}
                        onPdf={(src, name) => setPdfModal({ src, name })}
                        onOpenFile={openResolvedPath}
                      />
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
                      <ToolBlock sessionId={props.sessionId} block={block} result={block.id ? resultsById().get(block.id) : undefined} onLightbox={setLightbox} onOpenFile={openResolvedPath} />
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
            )
          }}</For>

          <Show when={props.liveStreamText}>
            <div class="msg-assistant">
              <div class="markdown" innerHTML={renderMarkdown(props.liveStreamText!)} />
            </div>
          </Show>

          <Show when={props.working && !props.liveStreamText}>
            <div class="working-pill" aria-label="Agent working">
              <span class="working-dot" /><span class="working-dot" /><span class="working-dot" />
              <span>{props.activeToolIntent ? `${props.activeToolIntent}…` : 'Working…'}</span>
            </div>
          </Show>
        </div>
      </div>

      <Show when={!nearBottom()}>
        <button class="jump-bottom-btn" aria-label="Jump to bottom" onClick={() => scrollToBottom(true)}>
          ↓ {unseen() > 0 ? `${unseen()} new` : ''}
        </button>
      </Show>

      <Show when={expandedTable()}>{(modal) => (
        <div class="md-table-modal" role="dialog" aria-modal="true" aria-label="Expanded table">
          <div class="md-table-modal-bar">
            <span>Table</span>
            <button
              ref={tableCloseBtn}
              class="btn btn-ghost"
              aria-label="Close expanded table"
              style={{ 'font-size': '20px', padding: '2px 10px' }}
              onClick={closeTableModal}
            >×</button>
          </div>
          <div class="md-table-modal-body" onClick={handleClick} innerHTML={modal().html} />
        </div>
      )}</Show>

      <Show when={pdfModal()}>{(pdf) => (
        <AttachmentPdf src={pdf().src} name={pdf().name} close={() => setPdfModal(null)}/>
      )}</Show>

      <Show when={lightbox()}>{(src) => (
        <Lightbox src={src()} onClose={() => setLightbox(null)} />
      )}</Show>
    </div>
  )
}
