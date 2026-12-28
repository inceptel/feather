import { ReplyDraft } from '../replies/ReplyActions'
import { useReplies } from '../replies/desk'
import { outgoing, selectedFiles, type VoiceSelection } from '../lib/outgoing'
import { ComposerHistory } from './ComposerHistory'
import { readyForMessage } from '../live/frames'
import { acceptFrames, AttachmentStrip, clearPreviews, type PendingAttachment } from './AttachmentStrip'
import { typing, type TypingScope } from '../writing/typing'
import { TypingToggle, TypingNotice } from '../writing/Controls'
import { ComposeActions } from './ComposeActions'
import { History } from 'lucide-solid'
import { Show, createEffect, createSignal, on, onCleanup, onMount, untrack } from 'solid-js'
import { type SessionItem, transcribeAudio } from '../api'
import { resizeImage } from '../lib/attachments'
import {
  deleteMediaRecord, listMediaRecords, patchMediaRecord, putMediaRecord,
  withMediaRecordClaim, type MediaOutboxRecord,
} from '../lib/mediaOutbox'
import { MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, isRetryableVoiceMemo } from '../lib/mediaRetry'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'
import { downloadBlob, extractPastedFiles, getInputHistory, isImageFile, pushInputHistory } from '../lib/composerUtils'
import { isEditableFocused } from '../lib/typeAhead'
import { AttachButton } from './AttachButton'
import { clearSentDraft, readDraft, warnStorage, writeDraft } from '../lib/drafts'
import { ComposerStatus } from './ComposerStatus'

export interface ComposerApi {
  focus: () => void
  typeChar: (ch: string) => void
  addFiles: (files: FileList | File[]) => void
  isExpanded: () => boolean
  collapse: () => void
}

interface Props {
  context?: TypingScope & {session?:SessionItem|null}
  sessionId: string
  phone?: boolean
  visible?: boolean
  disabled?: boolean
  onSend: (targetSessionId: string, text: string, messageId: string) => Promise<void>
  onMountRef?: (api: ComposerApi) => void
}

export function Composer(props: Props) {
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [expanded, setExpanded] = createSignal(false)
  const [long, setLong] = createSignal(false)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [files, setFiles] = createSignal<PendingAttachment[]>([])
  const [failedAudio, setFailedAudio] = createSignal<MediaOutboxRecord | null>(null)
  const [histIdx, setHistIdx] = createSignal(-1)
  const [dragActive, setDragActive] = createSignal(false)

  const replies = useReplies()
  replies?.bind(() => { setHistoryOpen(false); taRef?.focus({preventScroll:true}) })
  let savedDraft = ''
  let taRef: HTMLTextAreaElement | undefined
  let pendingSend: { sessionId: string; fingerprint: string; messageId: string } | null = null

  let disposed = false
  let capture: Promise<{draft:string; selection:VoiceSelection; ready:boolean}> | undefined
  const voice = createVoiceRecorder({
    beforeSend: () => {
      const sid = props.sessionId, draft = text()
      const note = replies?.snapshot(sid, props.context?.session, draft.trim() || 'Voice memo') || {}
      const initial = files()
      capture = readyForMessage(sid).then(ready => {
        // Only a video frame already being captured can join this send.
        const frames = ready && !disposed && props.sessionId===sid ? files().filter(f=>f.frame && !initial.includes(f)) : []
        const picked = [...frames, ...initial.filter(f=>!frames.some(g=>g.frame?.path===f.frame?.path))]
        return {draft, selection:{note, fileIds:picked.map(f=>f.id)}, ready}
      })
    },
    getSessionId: () => props.sessionId,
    onError: (msg) => setStatus(msg),
    onCaptured: async (blob, originId, autoSend) => {
      const take = capture
      capture = undefined
      const captured = autoSend ? await take : undefined
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm'
      const rec: MediaOutboxRecord = {
        id: crypto.randomUUID(),
        boxId: 'local',
        sessionId: originId,
        name: `voice-${Date.now().toString(36)}.${ext}`,
        kind: 'audio',
        status: 'transcribing',
        blob,
        draftText: captured?.draft || '', selection: captured?.selection,
        autoSend,
      }
      const left = autoSend ? !captured?.ready : (disposed || props.sessionId !== originId)
      if (left) { rec.status = 'failed'; rec.error = 'Saved voice memo. Retry to transcribe.' }
      await putMediaRecord(rec).catch(warnStorage)
      if (!left) await processAudioRecord(rec).catch(warnStorage)
      else if (!disposed && props.sessionId===originId) { setFailedAudio(rec); setStatus(rec.error!) }
    },
  })

  function resizeTextarea() {
    if (!taRef || expanded() || !taRef.clientWidth) return
    taRef.style.height = 'auto'
    const height = taRef.scrollHeight
    const style = getComputedStyle(taRef)
    const content = height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    setLong(content > 2.5 * parseFloat(style.lineHeight))
    taRef.style.height = Math.min(180, height) + 'px'
  }

  onMount(() => {
    let width = 0, frame = 0
    const observer = new ResizeObserver(([entry]) => {
      if (width === entry.contentRect.width) return
      width = entry.contentRect.width
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(resizeTextarea)
    })
    observer.observe(taRef!)
    onCleanup(() => { observer.disconnect(); cancelAnimationFrame(frame) })
  })
  createEffect(() => { if (!expanded()) queueMicrotask(resizeTextarea) })

  const edit = typing(()=>props.sessionId,()=>taRef,writeText,
    ()=>props.context && {...props.context,reply:replies?.reply()?.text},
    ()=>sending() || props.visible===false || !!props.disabled || voice.recording())
  function updateText(val:string, sid=props.sessionId) {
    if (sid===props.sessionId) edit.reset(val)
    return writeText(val,sid)
  }
  function writeText(val: string, sid = props.sessionId) {
    if (sid === props.sessionId) { setText(val); resizeTextarea() }
    const saved = writeDraft(sid,val)
    if (!saved) setStatus('Couldn’t save a draft on this device.')
    return saved
  }

  async function loadOutboxForSession(sid: string) {
    try {
      const records = await listMediaRecords('local', sid)
      if (disposed || props.sessionId !== sid) return
      const restoredFiles: PendingAttachment[] = []
      let restoredAudio: MediaOutboxRecord | null = null
      for (const r of records) {
        if (r.kind === 'audio') {
          if (r.status === 'failed' || r.status === 'transcribing') restoredAudio = { ...r, status:'failed' }
        } else {
          const isImg = r.kind === 'image'
          restoredFiles.push({
            id: r.id, name: r.name, blob: r.blob, isImage: isImg,
            previewUrl: isImg ? URL.createObjectURL(r.blob) : undefined,
            frame:r.frame, uploadedPath: r.uploadedPath, failed: r.status === 'failed', error: r.error,
          })
        }
      }
      if (restoredFiles.length) setFiles(current => {
        const keep = restoredFiles.filter(r => !current.some(c => c.id===r.id || (r.frame && c.frame?.path===r.frame.path)))
        clearPreviews(restoredFiles.filter(f => !keep.includes(f)))
        return [...keep, ...current]
      })
      if (restoredAudio) {
        setFailedAudio(restoredAudio)
        setStatus(restoredAudio.error || 'Recovered unsent voice memo — tap Retry or Download')
      }
    } catch (e) { warnStorage(e) }
  }

  createEffect(on(() => props.sessionId, (sid) => {
    voice.leave()
    const restored=readDraft(sid)
    setText(restored)
    edit.reset(restored)
    setHistIdx(-1)
    setHistoryOpen(false)
    clearPreviews(untrack(files))
    setFiles([])
    setFailedAudio(null)
    setStatus('')
    pendingSend = null
    queueMicrotask(resizeTextarea)
    void loadOutboxForSession(sid)
  }))

  createEffect(() => { if (props.visible === false) voice.leave() })

  async function addFiles(list: FileList | File[] | null) {
    if (!list || !list.length) return
    const originId = props.sessionId
    const items = Array.from(list)
    const added: PendingAttachment[] = []
    for (const raw of items) {
      const isImage = isImageFile(raw)
      const blob = isImage ? await resizeImage(raw) : raw
      const id = crypto.randomUUID()
      const name = raw.name || (isImage ? `pasted-${Date.now().toString(36)}.png` : 'attachment')
      added.push({ id, name, blob, isImage, previewUrl: isImage ? URL.createObjectURL(blob) : undefined })
      void putMediaRecord({ id, boxId: 'local', sessionId: originId, name, kind: isImage ? 'image' : 'file', status: 'draft', blob }).catch(warnStorage)
    }
    if (!disposed && props.sessionId === originId) setFiles(prev => [...prev, ...added])
    else clearPreviews(added)
  }

  acceptFrames(() => props.sessionId, () => !disposed && !sending() && !props.disabled, files, setFiles)

  function removeFile(id: string) {
    setFiles(prev => {
      const target = prev.find(x => x.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter(x => x.id !== id)
    })
    void deleteMediaRecord(id).catch(warnStorage)
  }

  function handlePaste(e: ClipboardEvent) {
    const pasted = extractPastedFiles(e.clipboardData)
    if (pasted.length) { e.preventDefault(); void addFiles(pasted) }
  }

  async function processAudioRecord(record: MediaOutboxRecord) {
    const originId = record.sessionId
    await withMediaRecordClaim(record.id, async () => {
      if (record.blob.size < MIN_AUDIO_BYTES || record.blob.size > MAX_AUDIO_BYTES) {
        const transcript = record.transcript
        const msg = record.blob.size < MIN_AUDIO_BYTES ? 'Recording too short (< 1 KB)' : 'Recording exceeds 25 MB transcription limit — tap Download'
        await patchMediaRecord(record.id, { status: 'failed', transcript, error: msg }).catch(warnStorage)
        if (props.sessionId === originId) { setFailedAudio({ ...record, transcript, status: 'failed', error: msg }); setStatus(msg) }
        return
      }
      if (props.sessionId === originId) { setStatus('Transcribing…'); setFailedAudio(null) }
      let transcript = record.transcript
      try {
        transcript ||= await transcribeAudio(record.blob, a => {
          if (props.sessionId === originId) setStatus(a > 1 ? `Transcribing · ${a}/3…` : 'Transcribing…')
        })
        if (!transcript) throw new Error('No speech detected')
        await patchMediaRecord(record.id, { status: 'transcribing', transcript, error: undefined }).catch(warnStorage)
        if (record.autoSend) {
          const combined = [(record.draftText || '').trim(), transcript].filter(Boolean).join(' ')
          const pending = selectedFiles(props.sessionId===originId ? files() : [], record.selection)
          if (!await sendPayload(originId, combined, pending, record))
            throw new Error('Voice message not confirmed. Check the chat before retrying.')
        } else {
          const curDraft = !disposed && props.sessionId === originId ? text() : readDraft(originId)
          if (!updateText(curDraft ? `${curDraft} ${transcript}` : transcript, originId)) throw new Error('Can’t save the transcript. Download the memo.')
          if (props.sessionId === originId) setStatus('')
        }
        await patchMediaRecord(record.id, { status: 'delivered' }).catch(warnStorage)
        await deleteMediaRecord(record.id).catch(warnStorage)
      } catch (err: any) {
        const msg = err?.message || 'Transcription failed'
        await patchMediaRecord(record.id, { status: 'failed', transcript, error: msg }).catch(warnStorage)
        if (props.sessionId === originId) { setFailedAudio({ ...record, transcript, status: 'failed', error: msg }); setStatus(msg) }
      }
    })
  }

  async function sendPayload(targetId: string, val: string, pending: PendingAttachment[], memo?: MediaOutboxRecord) {
    if ((!val && !pending.length) || sending()) return false
    if (props.sessionId===targetId) edit.cancel()
    const context = replies?.prepare(targetId,props.context?.session,val,memo?.selection?.note)
    const fp = JSON.stringify(context?.note) + `${val}::${pending.map(p => p.id).join(',')}`
    if (!pendingSend || pendingSend.sessionId !== targetId || pendingSend.fingerprint !== fp) {
      pendingSend = { sessionId: targetId, fingerprint: fp, messageId: crypto.randomUUID() }
    }
    const msgId = pendingSend.messageId
    const textBeforeSend = memo?.draftText ?? (props.sessionId === targetId ? text() : val)
    setSending(true)
    if (props.sessionId === targetId) setStatus('')
    try {
      const attempt = await outgoing(targetId, val, pending, context?.note || memo?.selection?.note || {}, msgId,
        msg => { if (props.sessionId === targetId) setStatus(msg) }, memo)
      await props.onSend(targetId, attempt.payload, attempt.messageId)
      attempt.confirmed?.()
      context?.sent()
      pendingSend = null
      if (val) pushInputHistory(val)
      for (const item of pending) void deleteMediaRecord(item.id).catch(warnStorage)
      clearPreviews(pending)
      clearSentDraft(targetId, textBeforeSend)
      if (!disposed && props.sessionId === targetId) {
        if (text() === textBeforeSend) { setText(''); edit.reset('') }
        setHistIdx(-1); setFiles(all => all.filter(f => !pending.includes(f))); setExpanded(false); setHistoryOpen(false); setStatus(''); resizeTextarea()
        if (!text()) taRef?.blur() // keep focus when the user is already typing the next message
      }
      return true
    } catch (err: any) {
      for (const item of pending) if (!item.uploadedPath) void patchMediaRecord(item.id, { status: 'failed', error: err?.message }).catch(warnStorage)
      if (props.sessionId === targetId) setStatus(err?.message || 'Send failed — tap Send to retry')
      return false
    } finally { setSending(false) }
  }

  async function submit() {
    edit.cancel()
    if (voice.recording()) { voice.stopAndSend(); return }
    const id = props.sessionId, val = text()
    if (await readyForMessage(id) && !disposed && props.sessionId===id && val===text())
      await sendPayload(id, val.trim(), [...files()])
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && historyOpen()) { e.preventDefault(); setHistoryOpen(false); return }
    if (e.key === 'Escape' && expanded()) { e.preventDefault(); setExpanded(false); return }
    if (e.key === 'Escape' && replies?.reply()) { e.preventDefault(); replies.select(); return }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void submit(); return }
    const el = taRef
    if (!el) return
    if (e.key === 'ArrowUp' && el.selectionStart === 0 && el.selectionEnd === 0) {
      const h = getInputHistory()
      if (!h.length) return
      if (histIdx() === -1) savedDraft = text()
      const next = histIdx() === -1 ? h.length - 1 : Math.max(0, histIdx() - 1)
      setHistIdx(next); updateText(h[next]); e.preventDefault()
    } else if (e.key === 'ArrowDown' && histIdx() !== -1 && el.selectionStart === text().length) {
      const h = getInputHistory()
      const next = histIdx() + 1
      if (next >= h.length) { setHistIdx(-1); updateText(savedDraft) }
      else { setHistIdx(next); updateText(h[next]) }
      e.preventDefault()
    }
  }

  onMount(() => {
    props.onMountRef?.({
      focus: () => taRef?.focus(),
      typeChar: (ch: string) => { taRef?.focus(); updateText(text() + ch) },
      addFiles: (list) => { void addFiles(list) },
      isExpanded: () => expanded(),
      collapse: () => setExpanded(false),
    })
    const onOnline = () => { const m = failedAudio(); if (m && !m.autoSend && isRetryableVoiceMemo(m)) void processAudioRecord(m) }
    const onWindowPaste = (e: ClipboardEvent) => {
      if (props.visible===false || props.disabled || e.defaultPrevented || e.target === taRef || isEditableFocused() || document.querySelector('.modal-backdrop,dialog[open]')) return
      const pasted = extractPastedFiles(e.clipboardData)
      if (pasted.length) { e.preventDefault(); void addFiles(pasted); return }
      const txt = e.clipboardData?.getData('text/plain')
      if (txt) { e.preventDefault(); taRef?.focus(); updateText(text() + txt) }
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('paste', onWindowPaste)
    onCleanup(() => { disposed = true; window.removeEventListener('online', onOnline); window.removeEventListener('paste', onWindowPaste); voice.cleanup(); clearPreviews(files()) })
  })
  const fmtTimer = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

  return (
    <div
      class={`composer ${expanded() ? 'composer-fullscreen' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragActive(true) }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragActive(false) }}
      onDrop={e => { e.preventDefault(); setDragActive(false); void addFiles(e.dataTransfer?.files || null) }}
    >
      <div class="composer-inner">
        <Show when={dragActive()}><div class="drop-banner">Drop images or files to attach</div></Show>

        <ComposerStatus status={status()} memo={failedAudio()}
          retry={m => void processAudioRecord(m).catch(warnStorage)}
          dismiss={m => { void deleteMediaRecord(m.id).catch(warnStorage); setFailedAudio(null); setStatus('') }} />

        <AttachmentStrip files={files()} remove={removeFile}/>

        <Show when={historyOpen()}>
          <ComposerHistory close={() => setHistoryOpen(false)} choose={item=>{updateText(item);taRef?.focus()}}/>
        </Show>
        <ReplyDraft/>
        <TypingNotice edit={edit}/>

        <div class="composer-row">
          <AttachButton buttonClass="icon-btn" onFiles={list => void addFiles(list)}/>
          <Show when={!props.phone}>
            <button type="button" class="icon-btn" title="Sent message history" aria-label="Sent message history"
              aria-expanded={historyOpen()} onClick={() => setHistoryOpen(v => !v)}><History size={20}/></button>
          </Show>
          <textarea
            ref={taRef}
            class="composer-input"
            rows={expanded() ? 14 : 1}
            enterkeyhint="send"
            placeholder={voice.recording() ? `Recording ${fmtTimer(voice.recSec())} — tap Send` : 'Message…'}
            value={text()}
            disabled={props.disabled}
            autocorrect={edit.enabled()?'off':undefined} spellcheck={edit.enabled()?false:undefined}
            onCompositionStart={edit.compose} onCompositionEnd={edit.composed}
            onInput={edit.input}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
          <TypingToggle edit={edit}/>
          <ComposeActions phone={props.phone} long={long()} expanded={expanded()} expand={()=>setExpanded(v=>!v)}
            voice={voice} time={fmtTimer(voice.recSec())} sending={sending()}
            disabled={!!props.disabled || sending() || (!voice.recording() && !text().trim() && !files().length)}
            submit={()=>void submit()}/>
        </div>
      </div>
    </div>
  )
}
