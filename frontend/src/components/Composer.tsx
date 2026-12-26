import { frameCaption, readyForMessage } from '../live/frames'
import { useLiveThread } from '../live/thread'
import { acceptFrames, AttachmentStrip, clearPreviews, warnStorage, type PendingAttachment } from './AttachmentStrip'
import { Show, createEffect, createSignal, on, onCleanup, onMount, untrack } from 'solid-js'
import { transcribeAudio, uploadFile, type SessionItem, type ChatMessage } from '../api'
import { resizeImage } from '../lib/attachments'
import {
  deleteMediaRecord,
  listMediaRecords,
  patchMediaRecord,
  putMediaRecord,
  withMediaRecordClaim,
  type MediaOutboxRecord,
} from '../lib/mediaOutbox'
import { MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, isRetryableVoiceMemo } from '../lib/mediaRetry'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'
import { downloadBlob, extractPastedImages, getInputHistory, isImageFile, pushInputHistory } from '../lib/composerUtils'
import { ComposerHistory } from './ComposerHistory'
import { useReplies } from '../replies/desk'
import { ReplyDraft } from '../replies/ReplyActions'
import { withNote } from '../replies/format'
import { typing } from '../writing/typing'
import { TypingControls } from '../writing/Controls'
import { readDraft, writeDraft, deliveryAttempt, clearSentDraft } from '../lib/drafts'
import { isEditableFocused } from '../lib/typeAhead'
import { AttachButton } from './AttachButton'
import { VoiceMotionBar } from './VoiceMotionBar'

interface Props {
  sessionId: string
  session: SessionItem | null
  messages: ChatMessage[]
  disabled?: boolean
  onSend: (targetSessionId: string, text: string, messageId: string) => Promise<void>
  onMountRef?: (api: ComposerApi) => void
}

export interface ComposerApi {
  focus: () => void
  typeChar: (ch: string) => void
  addFiles: (files: FileList | File[]) => void
  isExpanded: () => boolean
  collapse: () => void
}

export function Composer(props: Props) {
  const live = useLiveThread()
  let disposed = false
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [expanded, setExpanded] = createSignal(false)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [files, setFiles] = createSignal<PendingAttachment[]>([])
  const [failedAudio, setFailedAudio] = createSignal<MediaOutboxRecord | null>(null)
  const [histIdx, setHistIdx] = createSignal(-1)
  const [dragActive, setDragActive] = createSignal(false)

  let savedDraft = ''
  let taRef: HTMLTextAreaElement | undefined
  let pendingSend: { sessionId: string; fingerprint: string; messageId: string } | null = null

  const voice = createVoiceRecorder({
    getSessionId: () => props.sessionId,
    onError: (msg) => setStatus(msg),
    onCaptured: async (blob, originId, autoSend) => {
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm'
      const rec: MediaOutboxRecord = {
        id: crypto.randomUUID(),
        boxId: 'local',
        sessionId: originId,
        name: `voice-${Date.now().toString(36)}.${ext}`,
        kind: 'audio',
        status: 'transcribing',
        blob,
        draftText: autoSend ? (props.sessionId === originId ? text() : '') : '',
        autoSend,
      }
      await putMediaRecord(rec).catch(warnStorage)
      await processAudioRecord(rec)
    },
  })

  function resizeTextarea() {
    if (!taRef || expanded()) return
    taRef.style.height = 'auto'
    taRef.style.height = `${Math.min(180, taRef.scrollHeight)}px`
  }

  const replies = useReplies()
  replies?.bind(() => taRef?.focus({ preventScroll: true }))
  const edit = typing(() => props.sessionId, () => taRef, writeText,
    () => ({ title: props.session?.title || '', messages: props.messages, reply: replies?.reply()?.text }),
    () => sending() || !!props.disabled || voice.recording())

  function writeText(val: string, sid = props.sessionId) {
    if (sid === props.sessionId) { setText(val); resizeTextarea() }
    writeDraft(sid, val)
  }
  function updateText(val: string, sid = props.sessionId) {
    if (sid === props.sessionId) edit.reset(val)
    writeText(val, sid)
  }

  async function loadOutboxForSession(sid: string) {
    try {
      const records = await listMediaRecords('local', sid)
      if (disposed || props.sessionId !== sid) return
      const restoredFiles: PendingAttachment[] = []
      let restoredAudio: MediaOutboxRecord | null = null
      for (const r of records) {
        if (r.kind === 'audio') {
          if (r.status === 'failed' || r.status === 'transcribing') restoredAudio = { ...r, status: 'failed' }
        } else {
          const isImg = r.kind === 'image'
          restoredFiles.push({
            id: r.id, name: r.name, blob: r.blob, isImage: isImg, frame: r.frame,
            previewUrl: isImg ? URL.createObjectURL(r.blob) : undefined,
            uploadedPath: r.uploadedPath, failed: r.status === 'failed', error: r.error,
          })
        }
      }
      if (restoredFiles.length) setFiles(current => {
        const keep = restoredFiles.filter(r => !current.some(c => c.id === r.id || (r.frame && c.frame?.path === r.frame.path)))
        clearPreviews(restoredFiles.filter(f => !keep.includes(f)))
        return [...current, ...keep]
      })
      if (restoredAudio) {
        setFailedAudio(restoredAudio)
        setStatus(restoredAudio.error || 'Recovered unsent voice memo — tap Retry or Download')
      }
    } catch (err) { warnStorage(err) }
  }

  createEffect(on(() => props.sessionId, (sid) => {
    setText(readDraft(sid))
    edit.reset(text())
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

  async function addFiles(list: FileList | File[] | null) {
    if (!list || !list.length) return
    const originId = props.sessionId
    const items = Array.from(list)
    live?.share(originId, items)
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
    const pasted = extractPastedImages(e.clipboardData)
    if (pasted.length) { e.preventDefault(); void addFiles(pasted) }
  }

  async function processAudioRecord(record: MediaOutboxRecord) {
    const originId = record.sessionId
    await withMediaRecordClaim(record.id, async () => {
      if (record.blob.size < MIN_AUDIO_BYTES || record.blob.size > MAX_AUDIO_BYTES) {
        const msg = record.blob.size < MIN_AUDIO_BYTES ? 'Recording too short (< 1 KB)' : 'Recording exceeds 25 MB transcription limit — tap Download'
        await patchMediaRecord(record.id, { status: 'failed', error: msg }).catch(warnStorage)
        if (props.sessionId === originId) { setFailedAudio({ ...record, status: 'failed', error: msg }); setStatus(msg) }
        return
      }
      if (props.sessionId === originId) { setStatus('Transcribing…'); setFailedAudio(null) }
      let transcript = record.transcript
      try {
        transcript ||= await transcribeAudio(record.blob, a => {
          if (props.sessionId === originId) setStatus(a > 1 ? `Transcribing · ${a}/3…` : 'Transcribing…')
        })
        if (!transcript) throw new Error('No speech detected')
        if (record.autoSend) {
          // A transcript alone is not a delivery receipt. Retain the memo on reload.
          await patchMediaRecord(record.id, { status: 'transcribing', transcript, error: undefined }).catch(warnStorage)
          const original = record.draftText || ''
          const combined = [original.trim(), transcript].filter(Boolean).join(' ')
          if (!await readyForMessage(originId) || !await sendPayload(originId, combined, props.sessionId === originId ? [...files()] : [], original))
            throw new Error('Voice delivery unconfirmed. Check the chat before retrying.')
        } else {
          const curDraft = props.sessionId === originId ? text() : readDraft(originId)
          updateText(curDraft ? `${curDraft} ${transcript}` : transcript, originId)
          if (props.sessionId === originId) setStatus('')
        }
        await patchMediaRecord(record.id, { status: 'delivered', transcript, error: undefined }).catch(warnStorage)
        await deleteMediaRecord(record.id).catch(warnStorage)
      } catch (err: any) {
        const msg = err?.message || 'Transcription failed'
        await patchMediaRecord(record.id, { status: 'failed', transcript, error: msg }).catch(warnStorage)
        if (props.sessionId === originId) { setFailedAudio({ ...record, status: 'failed', transcript, error: msg }); setStatus(msg) }
      }
    })
  }

  async function sendPayload(targetId: string, val: string, pending: PendingAttachment[], capturedDraft?: string) {
    if ((!val && !pending.length) || sending()) return false
    edit.cancel()
    const context = replies?.prepare(targetId, props.session, val)
    const fp = JSON.stringify(context?.note) + `${val}::${pending.map(p => p.id).join(',')}`
    if (!pendingSend || pendingSend.sessionId !== targetId || pendingSend.fingerprint !== fp) {
      pendingSend = { sessionId: targetId, fingerprint: fp, messageId: crypto.randomUUID() }
    }
    const msgId = pendingSend.messageId
    const textBeforeSend = capturedDraft ?? (props.sessionId === targetId ? text() : val)
    setSending(true)
    if (props.sessionId === targetId) setStatus('')
    try {
      const parts: string[] = val ? [val] : []
      for (const item of pending) {
        let uploadedPath = item.uploadedPath
        if (!uploadedPath) {
          const up = await uploadFile(item.blob, item.name, item.id, a => {
            if (props.sessionId === targetId) setStatus(a > 1 ? `Uploading ${item.name} · ${a}/3…` : `Uploading ${item.name}…`)
          })
          uploadedPath = up.path
          item.uploadedPath = uploadedPath
          void patchMediaRecord(item.id, { status: 'uploaded', uploadedPath }).catch(warnStorage)
        }
        if (item.frame) parts.push(frameCaption(item.frame))
        parts.push(item.isImage ? `[Attached image: ${uploadedPath}]` : `[Attached file: ${uploadedPath}] (${item.name})`)
      }
      const body = withNote(parts.join('\n'), context?.note || {})
      const attempt = await deliveryAttempt(targetId, body, msgId)
      await props.onSend(targetId, body, attempt.messageId)
      attempt.confirmed()
      context?.sent()
      pendingSend = null
      if (val) pushInputHistory(val)
      for (const item of pending) void deleteMediaRecord(item.id).catch(warnStorage)
      clearPreviews(pending)
      clearSentDraft(targetId, textBeforeSend)
      if (props.sessionId === targetId) {
        if (text() === textBeforeSend) {
          edit.reset('')
          setText('')
        }
        setFiles(prev => prev.filter(f => !pending.includes(f)))
        setHistIdx(-1); setExpanded(false); setHistoryOpen(false); setStatus(''); resizeTextarea()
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
    if (voice.recording()) { voice.stopAndSend(); return }
    const id = props.sessionId, val = text()
    edit.cancel()
    if (await readyForMessage(id) && !disposed && props.sessionId === id && val === text())
      await sendPayload(id, val.trim(), [...files()])
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && historyOpen()) { e.preventDefault(); setHistoryOpen(false); return }
    if (e.key === 'Escape' && expanded()) { e.preventDefault(); setExpanded(false); return }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void submit(); return }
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
      if (e.defaultPrevented || e.target === taRef || isEditableFocused() || document.querySelector('.modal-backdrop,dialog[open]')) return
      const pasted = extractPastedImages(e.clipboardData)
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

        <VoiceMotionBar
          active={voice.recording()}
          spinState={voice.spinState()}
          peakDps={voice.motionPeakDps()}
          degrees={voice.motionDegrees()}
          series={voice.motionSeries()}
          calibrating={voice.tossCal()}
          calStats={voice.calStats()}
          onToggleCal={voice.toggleCalibration}
        />

        <Show when={status() || failedAudio()}>
          <div class="composer-status-bar">
            <span style={{ flex: '1' }}>{status()}</span>
            <Show when={failedAudio()}>{(memo) => (
              <>
                <Show when={isRetryableVoiceMemo(memo())}>
                  <button class="btn" style={{ 'min-height': '32px', padding: '4px 10px', 'font-size': '12px' }} onClick={() => void processAudioRecord(memo())}>Retry</button>
                </Show>
                <button class="btn" style={{ 'min-height': '32px', padding: '4px 10px', 'font-size': '12px' }} onClick={() => downloadBlob(memo().blob, memo().name)}>Download</button>
                <button class="btn btn-ghost" style={{ 'min-height': '32px', padding: '4px 10px', 'font-size': '12px' }} onClick={() => { void deleteMediaRecord(memo().id).catch(warnStorage); setFailedAudio(null); setStatus('') }}>Dismiss</button>
              </>
            )}</Show>
          </div>
        </Show>

        <AttachmentStrip files={files()} remove={removeFile} />
        <Show when={historyOpen()}>
          <ComposerHistory close={() => setHistoryOpen(false)} choose={item => { updateText(item); taRef?.focus() }} />
        </Show>
        <ReplyDraft />
        <TypingControls edit={edit} />

        <div class="composer-row">
          <AttachButton
            buttonClass="icon-btn"
            multiple
            onFiles={list => { void addFiles(list) }}
            onText={t => { updateText(text() ? `${text()}${t}` : t); taRef?.focus() }}
            onError={msg => setStatus(msg)}
          />
          <button type="button" class="icon-btn" title="Sent message history" aria-label="Sent message history" aria-expanded={historyOpen()} onClick={() => setHistoryOpen(v => !v)}>↑</button>
          <textarea
            ref={taRef}
            class="composer-input"
            rows={expanded() ? 14 : 1}
            enterkeyhint="send"
            placeholder={voice.recording() ? `Recording ${fmtTimer(voice.recSec())} — tap Send` : 'Message…'}
            value={text()}
            disabled={props.disabled}
            onInput={edit.input}
            onCompositionStart={edit.compose}
            onCompositionEnd={edit.composed}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
          <button type="button" class="icon-btn" title={expanded() ? 'Collapse editor (Esc)' : 'Full-screen editor'} aria-label={expanded() ? 'Collapse editor' : 'Expand editor'} onClick={() => setExpanded(v => !v)}>
            {expanded() ? '⤡' : '⤢'}
          </button>
          <button
            type="button"
            class={`icon-btn ${voice.recording() ? 'btn-danger' : ''}`}
            style={voice.recording() ? { background: `rgba(248, 81, 73, ${0.22 + voice.audioLevel() * 0.55})` } : undefined}
            title={voice.recording() ? 'Stop recording' : 'Voice memo'}
            aria-label={voice.recording() ? 'Stop recording' : 'Record voice memo'}
            onClick={() => void voice.toggleMic()}
          >
            {voice.recording() ? fmtTimer(voice.recSec()) : '🎙'}
          </button>
          <button
            type="button"
            class="btn btn-primary"
            style={{ 'min-height': '44px' }}
            disabled={props.disabled || sending() || (!voice.recording() && !text().trim() && !files().length)}
            onClick={() => void submit()}
          >
            {sending() ? '…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  )
}
