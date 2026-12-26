import { For, Show } from 'solid-js'
import { downloadBlob } from '../lib/composerUtils'

export interface PendingAttachment {
  id: string
  name: string
  blob: Blob
  isImage: boolean
  previewUrl?: string
  uploadedPath?: string
  failed?: boolean
  error?: string
}

export function clearPreviews(list: PendingAttachment[]) {
  for (const item of list) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
}

export function DraftFiles(props: { files: PendingAttachment[]; remove: (id: string) => void }) {
  return (
    <Show when={props.files.length > 0}>
      <div class="attach-strip">
        <For each={props.files}>{(f) => (
          <span class="attach-chip">
            <Show when={f.previewUrl} fallback={<span>📎</span>}><img class="attach-thumb" src={f.previewUrl} alt={f.name} /></Show>
            <span class="attach-name">{f.name}</span>
            <Show when={f.failed}><button type="button" class="attach-x" title="Download local copy" onClick={() => downloadBlob(f.blob, f.name)}>⬇</button></Show>
            <button type="button" class="attach-x" aria-label={`Remove ${f.name}`} onClick={() => props.remove(f.id)}>×</button>
          </span>
        )}</For>
      </div>
    </Show>
  )
}
