import { For, Show, createMemo } from 'solid-js'
import { extractAttachments } from '../lib/attachments'
import { renderMarkdown } from '../lib/markdown'
import { fileUrl, fileKind } from '../lib/path'

export function TextWithAttachments(props: {
  text: string
  onLightbox: (src: string) => void
  onPdf: (src: string, name: string) => void
  onOpenFile: (path: string, line?: number) => void
}) {
  const parsed = createMemo(() => extractAttachments(props.text))
  return (
    <>
      <Show when={parsed().images.length > 0 || parsed().files.length > 0}>
        <div class="msg-attachments">
          <For each={parsed().images}>{(imgPath) => (
            <img data-attachment={imgPath} class="msg-img" src={fileUrl(imgPath)} alt={imgPath.split('/').pop() || 'image'} loading="lazy"
              onClick={() => props.onLightbox(fileUrl(imgPath))} />
          )}</For>
          <For each={parsed().files}>{(f) => (
            <button
              class="chip" data-attachment={f.path} data-title={f.name}
              style={{ cursor: 'pointer' }}
              onClick={() => fileKind(f.path) === 'pdf' ? props.onPdf(fileUrl(f.path), f.name) : props.onOpenFile(f.path)}
            >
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
