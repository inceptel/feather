import { For, Show, createMemo, createSignal } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { InboxAttachment, InboxCard } from '../api'
import { apiUrl, fileUrl, pageUrl } from '../lib/path'
import { Lightbox } from './Lightbox'
import { MarkdownPreview } from './MarkdownPreview'

function source(item: { target?: string; src?: string; url?: string }, html = false) {
  const raw = item.target || item.src || item.url || ''
  if (!raw || /^(https?:\/\/|data:|\.\/)/i.test(raw)) return raw
  if (/^\/(api|uploads)\//.test(raw)) return apiUrl(raw)
  return html ? pageUrl(raw) : fileUrl(raw)
}

function Attachment(props: { item: InboxAttachment }) {
  const item = props.item
  const [show, setShow] = createSignal(false)
  const images = createMemo(() => (item.type === 'carousel' ? item.slides || [] : [item]).map(slide => ({
    src: source(slide), label: slide.title || item.title || 'Attachment', caption: slide.caption,
  })))
  return <figure>
    <Show when={item.type === 'image' || item.type === 'carousel'}>
      <Show when={images()[0]}>{first =>
        <button class="inbox-image" onClick={() => setShow(true)}>
          <img loading="lazy" src={first().src} alt={first().label}/>
          <Show when={images().length > 1}>{images().length} images</Show>
        </button>
      }</Show>
      <Show when={show()}><Portal><Lightbox images={images()} onClose={() => setShow(false)}/></Portal></Show>
    </Show>
    <Show when={item.type === 'video'}><video controls playsinline preload="metadata" src={source(item)}/></Show>
    <Show when={item.type === 'audio'}><audio controls preload="metadata" src={source(item)}/></Show>
    <Show when={item.type === 'html'}>
      <Show when={show()} fallback={<button class="btn" onClick={() => setShow(true)}>Open {item.title || 'page'}</button>}>
        <iframe sandbox="allow-scripts" src={source(item, true)} title={item.title || 'Interactive preview'}/>
      </Show>
    </Show>
    <Show when={item.type === 'mermaid' || item.type === 'chart'}><pre>{item.code || item.caption}</pre></Show>
    <Show when={item.type === 'markdown'}><MarkdownPreview text={item.code || item.caption || ''}/></Show>
    <Show when={item.caption && item.type !== 'markdown'}><figcaption>{item.caption}</figcaption></Show>
  </figure>
}

export function InboxRichCard(props: { card: InboxCard }) {
  return <div class="inbox-detail">
    <Show when={!props.card.sessionId}>
      <MarkdownPreview text={props.card.rawText || props.card.summary || props.card.headline}/>
      <Show when={props.card.question && !props.card.rawText?.includes(props.card.question)}><p>{props.card.question}</p></Show>
    </Show>
    <For each={props.card.attachments}>{item => <Attachment item={item}/>}</For>
  </div>
}
