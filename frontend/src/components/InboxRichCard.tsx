import { For, Show, createEffect, createSignal } from 'solid-js'
import { Icon } from './Icon'
import type { InboxAttachment, InboxCard } from '../api'
import { fileUrl, pageUrl } from '../lib/path'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'

function resolveMediaSrc(att: { src?: string; url?: string; target?: string }): string {
  const raw = att.src || att.url || att.target || ''
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:') || raw.startsWith('./') || raw.startsWith('/api/') || raw.startsWith('/uploads/')) {
    return raw
  }
  return fileUrl(raw)
}

function resolvePageSrc(att: { src?: string; url?: string; target?: string }): string {
  const raw = att.target || att.src || att.url || ''
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('/api/page/')) return raw
  return pageUrl(raw)
}

export function InboxAttachmentCard(props: {
  attachment: InboxAttachment
  fullscreen?: boolean
  onExpand?: () => void
}) {
  const [slideIdx, setSlideIdx] = createSignal(0)
  const att = () => props.attachment

  const slides = () => att().slides || []
  const stepSlide = (delta: number) => {
    const len = slides().length
    if (!len) return
    setSlideIdx(i => (i + delta + len) % len)
  }

  return (
    <div class={`imsg-rich-card ${props.fullscreen ? 'is-full' : ''}`}>
      <div class="imsg-rich-head">
        <strong>{att().title || att().type.toUpperCase()}</strong>
        <span class="imsg-rich-kind">{att().type}</span>
        <Show when={!props.fullscreen && props.onExpand}>
          <button type="button" class="imsg-expand-btn" onClick={() => props.onExpand?.()}>
            <Icon name="expand" size={14}/>Fullscreen
          </button>
        </Show>
      </div>

      <Show when={att().type === 'image'}>
        <img
          class="imsg-rich-img"
          src={resolveMediaSrc(att())}
          alt={att().title || 'Attachment'}
          onClick={() => props.onExpand?.()}
        />
      </Show>

      <Show when={att().type === 'video'}>
        <video
          class="imsg-rich-video"
          src={resolveMediaSrc(att())}
          controls
          playsinline
          preload="metadata"
        />
      </Show>

      <Show when={att().type === 'audio'}>
        <audio
          class="imsg-rich-audio"
          src={resolveMediaSrc(att())}
          controls
          preload="metadata"
        />
      </Show>

      <Show when={att().type === 'html'}>
        <iframe
          class="imsg-rich-iframe"
          title={att().title || 'Interactive preview'}
          sandbox="allow-scripts allow-same-origin allow-forms"
          src={resolvePageSrc(att())}
        />
      </Show>

      <Show when={att().type === 'carousel' && slides().length > 0}>
        <div class="imsg-carousel">
          <img
            class="imsg-rich-img"
            src={resolveMediaSrc(slides()[slideIdx()] || {})}
            alt={slides()[slideIdx()]?.title || 'Slide'}
            onClick={() => props.onExpand?.()}
          />
          <Show when={slides()[slideIdx()]?.caption}>
            <div class="imsg-rich-cap">{slides()[slideIdx()]?.caption}</div>
          </Show>
          <div class="imsg-car-nav">
            <div class="imsg-car-dots">
              <For each={slides()}>{(_, idx) => (
                <button
                  type="button"
                  class={`imsg-car-dot ${idx() === slideIdx() ? 'on' : ''}`}
                  aria-label={`Slide ${idx() + 1}`}
                  onClick={() => setSlideIdx(idx())}
                />
              )}</For>
            </div>
            <div class="imsg-car-arrows">
              <button type="button" class="imsg-car-btn" aria-label="Previous slide" onClick={() => stepSlide(-1)}><Icon name="chevron-left" size={19}/></button>
              <button type="button" class="imsg-car-btn" aria-label="Next slide" onClick={() => stepSlide(1)}><Icon name="chevron-right" size={19}/></button>
            </div>
          </div>
        </div>
      </Show>

      <Show when={att().type === 'mermaid' || att().type === 'chart'}>
        <pre class="imsg-rich-code">{att().code || att().caption || ''}</pre>
      </Show>

      <Show when={att().caption && att().type !== 'carousel'}>
        <div class="imsg-rich-cap">{att().caption}</div>
      </Show>
    </div>
  )
}

export function InboxFullscreenModal(props: {
  card: InboxCard
  attachment?: InboxAttachment | null
  onClose: () => void
}) {
  let mdRef: HTMLDivElement | undefined

  createEffect(() => {
    void props.card.id
    if (renderMarkdown(props.card.rawText || props.card.summary || '') === undefined) return
    queueMicrotask(() => { if (mdRef) enhanceMarkdownDom(mdRef) })
  })

  return (
    <div
      class="imsg-fs-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={props.card.headline || 'Expanded item'}
      onClick={e => { if (e.target === e.currentTarget) props.onClose() }}
    >
      <div class="imsg-fs-sheet">
        <div class="imsg-fs-head">
          <div class="imsg-fs-title">
            <strong>{props.card.headline || props.card.chatTitle}</strong>
            <span>{props.card.chatTitle}</span>
          </div>
          <button type="button" class="imsg-fs-close" aria-label="Close fullscreen" onClick={props.onClose}><Icon name="close" size={18}/></button>
        </div>
        <div class="imsg-fs-body">
          <Show when={props.attachment}>{(att) => (
            <InboxAttachmentCard attachment={att()} fullscreen />
          )}</Show>
          <Show when={!props.attachment && (props.card.attachments?.length || 0) > 0}>
            <For each={props.card.attachments}>{(att) => (
              <InboxAttachmentCard attachment={att} fullscreen />
            )}</For>
          </Show>
          <Show when={props.card.rawText || props.card.summary}>
            <div ref={mdRef} class="imsg-fs-md markdown" innerHTML={renderMarkdown(props.card.rawText || props.card.summary || '')} />
          </Show>
        </div>
      </div>
    </div>
  )
}
