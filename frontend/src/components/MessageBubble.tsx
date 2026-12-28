import { Icon } from './Icon'
import { ReplyActions, SentNote } from '../replies/ReplyActions'
import type { ContextNote } from '../replies/format'
import { LiveSlot } from '../live/LiveSlot'
import { For, Show, createMemo, type JSX } from 'solid-js'
import type { ChatMessage, ContentBlock } from '../api'
import { agentNotice } from '../lib/agentNotice'
import { extractAttachments } from '../lib/attachments'
import { renderMarkdown } from '../lib/markdown'
import {
  dedupeImages,
  extractImagesFromText,
  extractImagesFromToolBlocks,
  type InlineImageItem,
} from '../lib/mediaExtract'
import { ToolBlock } from './ActivityGroup'
import { ImageGallery } from './ImageGallery'
import { TextWithAttachments } from './TextWithAttachments'

export function formatClock(iso?: string): string {
  if (!iso) return ''
  try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }
  catch { return '' }
}

export function plainMessageText(msg: ChatMessage): string {
  return (msg.content || [])
    .filter(b => b.type === 'text' && b.text)
    .map(b => extractAttachments(b.text!).cleanText)
    .filter(Boolean)
    .join('\n\n')
}

export function imagesForMessage(
  msg: ChatMessage,
  resultsById: Map<string, ContentBlock>,
  cwd?: string,
): InlineImageItem[] {
  const items: InlineImageItem[] = []
  for (const b of msg.content || []) {
    if (b.type === 'text' && b.text) items.push(...extractImagesFromText(b.text, cwd))
  }
  items.push(...extractImagesFromToolBlocks(msg.content || [], resultsById, cwd))
  return dedupeImages(items)
}

export function isAgentNoticeMessage(msg: ChatMessage): boolean {
  return Boolean(noticeFor(msg))
}

function noticeFor(msg: ChatMessage) {
  if (msg.role !== 'user') return null
  const textBlocks = (msg.content || []).filter(b => b.type === 'text' && b.text)
  if (!textBlocks.length) return null
  return agentNotice(textBlocks.map(b => b.text!).join('\n'))
}

export function MessageBubble(props: {
  sessionId: string
  // A question card stands in for the text it was built from.
  card?: JSX.Element
  hasCard?: boolean
  msg: ChatMessage
  cwd?: string
  resultsById: Map<string, ContentBlock>
  galleryCollapsed: boolean
  onToggleGallery: (collapsed: boolean) => void
  copied: boolean
  onCopy: () => void
  onOpenLightbox: (images: InlineImageItem[], index?: number) => void
  onPdf: (src: string, name: string) => void
  onOpenFile: (path: string, line?: number) => void
  last?: boolean
  promptsOnly?: boolean
  onViewReply?: () => void
  canReply: boolean
  note?: ContextNote
  onJump: (id:string) => boolean
}) {
  let bubble!: HTMLDivElement
  const notice = createMemo(() => noticeFor(props.msg))
  const imgs = createMemo(() => props.hasCard ? [] : imagesForMessage(props.msg, props.resultsById, props.cwd))

  function onBubbleClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null
    const imgRef = target?.closest('.md-img-ref') as HTMLButtonElement | null
    if (!imgRef) return
    e.stopPropagation()
    const src = imgRef.getAttribute('data-img-src') || ''
    const list = imgs()
    const idx = list.findIndex(i => i.src === src)
    if (idx >= 0) {
      props.onOpenLightbox(list, idx)
    } else if (src) {
      props.onOpenLightbox([{ src, label: imgRef.textContent?.trim() || 'image' }], 0)
    }
  }

  return (
    <Show
      when={!notice()}
      fallback={
        <details data-message-id={props.msg.uuid} class="agent-notice">
          <summary>
            <Icon name={notice()!.icon} size={14}/>
            <span>{notice()!.label}</span>
            <Show when={props.msg.timestamp}><span class="agent-notice-time">{formatClock(props.msg.timestamp)}</span></Show>
          </summary>
          <div class="agent-notice-body">
            <div class="markdown" innerHTML={renderMarkdown(notice()!.body)} />
          </div>
        </details>
      }
    >
      <div
        ref={bubble}
        class={props.msg.role === 'user' ? 'msg-user' : 'msg-assistant'}
        data-message-id={props.msg.uuid}
        data-has-gallery={imgs().length > 0 ? '1' : undefined}
        onClick={onBubbleClick}
      >
        <Show when={props.note}>{note=><SentNote note={note()} jump={props.onJump}/>}</Show>
        <Show when={props.msg.role === 'user' && imgs().length > 0}>
          <ImageGallery
            images={imgs()}
            collapsed={props.galleryCollapsed}
            onToggleCollapsed={props.onToggleGallery}
            onOpenLightbox={props.onOpenLightbox}
          />
        </Show>

        <Show when={props.hasCard}>{props.card}</Show>
        <For each={props.hasCard ? [] : props.msg.content || []}>{(block) => (
          <>
            <Show when={block.type === 'text' && block.text}>
              <TextWithAttachments
                text={block.text!}
                onPdf={props.onPdf}
                onOpenFile={props.onOpenFile}
              />
            </Show>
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

        <Show when={props.msg.role === 'assistant' && !props.hasCard && /\.(?:html?|mp4|mov|m4v|webm|mkv)\b/i.test(plainMessageText(props.msg))}>
          <LiveSlot bubble={bubble} row={props.msg.uuid} sessionId={props.sessionId} cwd={props.cwd} last={!!props.last}/>
        </Show>
        <Show when={props.msg.role !== 'user' && imgs().length > 0}>
          <ImageGallery
            images={imgs()}
            collapsed={props.galleryCollapsed}
            onToggleCollapsed={props.onToggleGallery}
            onOpenLightbox={props.onOpenLightbox}
          />
        </Show>

        <Show when={props.msg.role === 'user' || plainMessageText(props.msg) || imgs().length > 0}>
          <div class="msg-meta">
            <Show when={props.msg.timestamp}><span>{formatClock(props.msg.timestamp)}</span></Show>
            <Show when={props.msg.role === 'user' && props.msg.delivery}>
              <span
                title={props.msg.delivery === 'delivered' ? 'Received by agent' : 'Sent to terminal'}
                class="msg-delivery" classList={{ received: props.msg.delivery === 'delivered' }}
              >
                <Icon name={props.msg.delivery === 'delivered' ? 'check-all' : 'check'} size={15}/>
              </span>
            </Show>
            <Show when={props.promptsOnly && props.onViewReply}>
              <button type="button" class="msg-act-btn msg-view-reply-btn" onClick={props.onViewReply}>
                View reply<Icon name="open" size={14}/>
              </button>
            </Show>
            <Show when={plainMessageText(props.msg)}>
              <span class="msg-actions">
                <Show when={props.msg.role==='assistant'}>
                  <ReplyActions id={props.msg.uuid} text={plainMessageText(props.msg)} enabled={props.canReply}/>
                </Show>
                <button class="msg-act-btn" title="Copy message" onClick={props.onCopy}>
                  {props.copied ? 'Copied' : 'Copy'}
                </button>
              </span>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
