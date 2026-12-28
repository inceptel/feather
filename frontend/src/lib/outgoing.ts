import { uploadFile } from '../api'
import { frameCaption } from '../live/frames'
import type { PendingAttachment } from '../components/AttachmentStrip'
import { withNote, type ContextNote } from '../replies/format'
import { patchMediaRecord, type MediaOutboxRecord } from './mediaOutbox'
import { deliveryAttempt, warnStorage } from './drafts'

// Capture the selection at Send. Transcription can finish after the user
// has selected a new reply, started another draft or left the chat.
export interface VoiceSelection {
  note: ContextNote
  fileIds: string[]
  attempt?: { payload:string; messageId:string }
}

export function selectedFiles(files:PendingAttachment[], selection?:VoiceSelection) {
  if (!selection) return files
  const byId = new Map(files.map(f=>[f.id,f]))
  const pending = selection.fileIds.flatMap(id=>byId.get(id) || [])
  if (!selection.attempt && pending.length!==selection.fileIds.length)
    throw new Error('An attachment is missing. Your voice message was kept. Download the memo before dismissing it.')
  return pending
}

export async function outgoing(id:string, text:string, files:PendingAttachment[], note:ContextNote,
  messageId:string, progress:(msg:string)=>void, memo?:MediaOutboxRecord):Promise<{payload:string; messageId:string; confirmed?:()=>void}> {
  // A retry after a lost response must reuse both the receipt and exact
  // annotated text, including any previously uploaded paths.
  const frozen = memo?.selection?.attempt
  if (frozen) return frozen
  const parts = text ? [text] : []
  for (const item of files) {
    if (!item.uploadedPath) {
      const up = await uploadFile(item.blob, item.name, item.id, a => {
        progress(a > 1 ? `Uploading ${item.name} · ${a}/3…` : `Uploading ${item.name}…`)
      })
      item.uploadedPath = up.path
      void patchMediaRecord(item.id, { status: 'uploaded', uploadedPath: up.path }).catch(warnStorage)
    }
    if (item.frame) parts.push(frameCaption(item.frame))
    parts.push(item.isImage ? `[Attached image: ${item.uploadedPath}]` : `[Attached file: ${item.uploadedPath}] (${item.name})`)
  }
  const payload = withNote(parts.join('\n'),note)
  if (!memo) return { payload, ...await deliveryAttempt(id, payload, messageId) }
  // Old recordings may already have a receipt in draft storage. New ones
  // have a unique ID of their own and never overwrite a later text receipt.
  const attempt = memo.selection ? { messageId:memo.id } : await deliveryAttempt(id, payload, messageId)
  const selection = memo.selection ?? { note, fileIds:files.map(f=>f.id) }
  memo.selection = { ...selection, attempt:{ payload, messageId:attempt.messageId } }
  await patchMediaRecord(memo.id, {selection:memo.selection}).catch(warnStorage)
  return { payload, ...attempt }
}
