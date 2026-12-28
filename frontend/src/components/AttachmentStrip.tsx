import { For, Show, createEffect, on, onCleanup, type Accessor, type Setter } from 'solid-js'
import { Icon } from './Icon'
import { frameCaption, frameLabel, frameName, registerFrames, type FrameNote } from '../live/frames'
import { putMediaRecord } from '../lib/mediaOutbox'
import { warnStorage } from '../lib/drafts'
import { downloadBlob } from '../lib/composerUtils'

export interface PendingAttachment {
  id: string
  name: string
  blob: Blob
  isImage: boolean
  previewUrl?: string
  frame?: FrameNote
  uploadedPath?: string
  failed?: boolean
  error?: string
}

export function clearPreviews(list: PendingAttachment[]) {
  for (const item of list) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
}

export function acceptFrames(getId: Accessor<string>, usable: Accessor<boolean>,
  files: Accessor<PendingAttachment[]>, setFiles: Setter<PendingAttachment[]>) {
  createEffect(on(() => getId(), sid => {
    const ready = () => getId()===sid && usable()
    onCleanup(registerFrames(sid, {
      ready,
      accept(frame, blob) {
        if (!ready()) return false
        const id = crypto.randomUUID(), name = frameName(frame)
        const item = {id, name, frame, blob, isImage:true, previewUrl:URL.createObjectURL(blob)}
        // A later pause replaces just this film's unsent, automatic frame.
        const old = files().filter(f => f.frame?.path===frame.path)
        setFiles(current => [item, ...current.filter(f => !old.includes(f))])
        clearPreviews(old)
        void putMediaRecord({id, name, frame, blob, sessionId:sid, boxId:'local', kind:'image', status:'draft'},
          old.map(f => f.id)).catch(warnStorage)
        return true
      },
    }))
  }))
}

export function AttachmentStrip(props: { files: PendingAttachment[]; remove: (id: string) => void }) {
  return (
    <Show when={props.files.length > 0}>
      <div class="attach-strip">
        <For each={props.files}>{(f) => (
          <span class="attach-chip" classList={{'film-frame':!!f.frame}}>
            <Show when={f.previewUrl} fallback={<Icon name="attach" size={15}/>}><img class="attach-thumb" src={f.previewUrl} alt={f.name} /></Show>
            <span class="attach-name" title={f.frame ? frameCaption(f.frame) : f.name}>{f.frame ? frameLabel(f.frame) : f.name}</span>
            <Show when={f.failed}><button type="button" class="attach-x" title="Download local copy" aria-label="Download local copy" onClick={() => downloadBlob(f.blob, f.name)}><Icon name="download" size={15}/></button></Show>
            <button type="button" class="attach-x" aria-label={`Remove ${f.frame ? frameLabel(f.frame) : f.name}`} onClick={() => props.remove(f.id)}><Icon name="close" size={15}/></button>
          </span>
        )}</For>
      </div>
    </Show>
  )
}
