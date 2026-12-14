import { History, Maximize2, Minimize2, Mic, Paperclip, ArrowUp } from 'lucide-solid'
import { For, Show, createEffect, createSignal, on, onCleanup, onMount, untrack } from 'solid-js'
import { transcribeAudio, uploadFile } from '../api'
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
import { downloadBlob, extractPastedImages, getInputHistory, pushInputHistory } from '../lib/composerUtils'
import { clearSentDraft, deliveryAttempt, readDraft, warnStorage, writeDraft } from '../lib/drafts'
import { ComposerStatus } from './ComposerStatus'
import { VoiceMotionBar } from './VoiceMotionBar'

interface Props {
  sessionId: string
  phone?: boolean
  visible?: boolean
  disabled?: boolean
  onSend: (targetSessionId: string, text: string, messageId: string) => Promise<void>
  onMountRef?: (api: {
    focus: () => void
    typeChar: (ch: string) => void
    addFiles: (files: FileList | File[]) => void
    isExpanded: () => boolean
    collapse: () => void
  }) => void
}

interface PendingAttachment {
  id: string
  name: string
  blob: Blob
  isImage: boolean
  previewUrl?: string
  uploadedPath?: string
  failed?: boolean
  error?: string
}

export function Composer(props: Props) {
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
  let fileInputRef: HTMLInputElement | undefined
  let pendingSend: { sessionId: string; fingerprint: string; messageId: string } | null = null

  let disposed = false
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
      const left = !autoSend && (disposed || props.sessionId !== originId)
      if (left) { rec.status = 'failed'; rec.error = 'Saved voice memo. Retry to transcribe.' }
      await putMediaRecord(rec).catch(warnStorage)
      if (!left) await processAudioRecord(rec).catch(warnStorage)
    },
  })

  function clearPreviews(list: PendingAttachment[]) {
    for (const item of list) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
  }

  function resizeTextarea() {
    if (!taRef || expanded()) return
    taRef.style.height = 'auto'
    taRef.style.height = `${Math.min(180, taRef.scrollHeight)}px`
  }

  function updateText(val: string, sid = props.sessionId) {
    if (sid === props.sessionId) { setText(val); resizeTextarea() }
    const saved = writeDraft(sid,val)
    if (!saved) setStatus('Couldn’t save a draft on this device.')
    return saved
  }

  async function loadOutboxForSession(sid: string) {
    try {
      const records = await listMediaRecords('local', sid)
      if (props.sessionId !== sid) return
      const restoredFiles: PendingAttachment[] = []
      let restoredAudio: MediaOutboxRecord | null = null
      for (const r of records) {
        if (r.kind === 'audio') {
          if (r.status === 'failed' || r.status === 'transcribing') restoredAudio = r
        } else {
          const isImg = r.kind === 'image'
          restoredFiles.push({
            id: r.id, name: r.name, blob: r.blob, isImage: isImg,
            previewUrl: isImg ? URL.createObjectURL(r.blob) : undefined,
            uploadedPath: r.uploadedPath, failed: r.status === 'failed', error: r.error,
          })
        }
      }
      if (restoredFiles.length) setFiles(restoredFiles)
      if (restoredAudio) {
        setFailedAudio(restoredAudio)
        setStatus(restoredAudio.error || 'Recovered unsent voice memo — tap Retry or Download')
      }
    } catch (e) { warnStorage(e) }
  }

  createEffect(on(() => props.sessionId, (sid) => {
    voice.leave()
    setText(readDraft(sid))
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
      const isImage = raw.type.startsWith('image/')
      const blob = isImage ? await resizeImage(raw) : raw
      const id = crypto.randomUUID()
      const name = raw.name || (isImage ? `pasted-${Date.now().toString(36)}.png` : 'attachment')
      added.push({ id, name, blob, isImage, previewUrl: isImage ? URL.createObjectURL(blob) : undefined })
      void putMediaRecord({ id, boxId: 'local', sessionId: originId, name, kind: isImage ? 'image' : 'file', status: 'draft', blob }).catch(warnStorage)
    }
    if (props.sessionId === originId) setFiles(prev => [...prev, ...added])
  }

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
          if (!await sendPayload(originId, combined, props.sessionId === originId ? [...files()] : [])) {
            throw new Error('Voice message not confirmed. Retry or download your recording.')
          }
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

  async function sendPayload(targetId: string, val: string, pending: PendingAttachment[]) {
    if ((!val && !pending.length) || sending()) return false
    const fp = `${val}::${pending.map(p => p.id).join(',')}`
    if (!pendingSend || pendingSend.sessionId !== targetId || pendingSend.fingerprint !== fp) {
      pendingSend = { sessionId: targetId, fingerprint: fp, messageId: crypto.randomUUID() }
    }
    const msgId = pendingSend.messageId
    const textBeforeSend = props.sessionId === targetId ? text() : val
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
        parts.push(item.isImage ? `[Attached image: ${uploadedPath}]` : `[Attached file: ${uploadedPath}] (${item.name})`)
      }
      const payload = parts.join('\n')
      const attempt = await deliveryAttempt(targetId, payload, msgId)
      await props.onSend(targetId, payload, attempt.messageId)
      attempt.confirmed()
      pendingSend = null
      if (val) pushInputHistory(val)
      for (const item of pending) void deleteMediaRecord(item.id).catch(warnStorage)
      clearPreviews(pending)
      if (props.sessionId === targetId) {
        if (text() === textBeforeSend || text().trim() === val) {
          setText('')
          clearSentDraft(targetId, textBeforeSend)
        }
        setHistIdx(-1); setFiles(all => all.filter(f => !pending.includes(f))); setExpanded(false); setHistoryOpen(false); setStatus(''); resizeTextarea()
        if (!text()) taRef?.blur() // keep focus when the user is already typing the next message
      } else {
        clearSentDraft(targetId, textBeforeSend)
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
    await sendPayload(props.sessionId, text().trim(), [...files()])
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
    window.addEventListener('online', onOnline)
    onCleanup(() => { disposed = true; window.removeEventListener('online', onOnline); voice.cleanup(); clearPreviews(files()) })
  })

  const fmtTimer = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  const recentHistory = () => getInputHistory().slice(-25).reverse()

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

        <ComposerStatus status={status()} memo={failedAudio()}
          retry={m => void processAudioRecord(m).catch(warnStorage)}
          dismiss={m => { void deleteMediaRecord(m.id).catch(warnStorage); setFailedAudio(null); setStatus('') }} />

        <Show when={files().length > 0}>
          <div class="attach-strip">
            <For each={files()}>{(f) => (
              <span class="attach-chip">
                <Show when={f.previewUrl} fallback={<span>📎</span>}><img class="attach-thumb" src={f.previewUrl} alt={f.name} /></Show>
                <span class="attach-name">{f.name}</span>
                <Show when={f.failed}><button type="button" class="attach-x" title="Download local copy" onClick={() => downloadBlob(f.blob, f.name)}>⬇</button></Show>
                <button type="button" class="attach-x" aria-label={`Remove ${f.name}`} onClick={() => removeFile(f.id)}>×</button>
              </span>
            )}</For>
          </div>
        </Show>

        <Show when={historyOpen()}>
          <div class="history-popover">
            <div class="history-popover-head">
              <span>Sent history</span>
              <button type="button" class="btn btn-ghost" style={{ 'min-height': '28px', padding: '2px 8px' }} onClick={() => setHistoryOpen(false)}>✕</button>
            </div>
            <For each={recentHistory()} fallback={<div class="muted" style={{ padding: '8px', 'font-size': '12px' }}>No history yet</div>}>{(item) => (
              <button type="button" class="history-item" onClick={() => { updateText(item); setHistoryOpen(false); taRef?.focus() }}>{item.slice(0, 140)}</button>
            )}</For>
          </div>
        </Show>

        <div class="composer-row">
          <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }} onChange={e => { void addFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
          <button type="button" class="icon-btn" title="Attach files or images" aria-label="Attach files" onClick={() => fileInputRef?.click()}>{props.phone ? <Paperclip size={20}/> : '+'}</button>
          <button type="button" class="icon-btn" title="Sent message history" aria-label="Sent message history" aria-expanded={historyOpen()} onClick={() => setHistoryOpen(v => !v)}>{props.phone ? <History size={21}/> : '↑'}</button>
          <textarea
            ref={taRef}
            class="composer-input"
            rows={expanded() ? 14 : 1}
            enterkeyhint="send"
            placeholder={voice.recording() ? `Recording ${fmtTimer(voice.recSec())} — tap Send` : 'Message…'}
            value={text()}
            disabled={props.disabled}
            onInput={e => updateText(e.currentTarget.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
          <button type="button" class="icon-btn" title={expanded() ? 'Collapse editor (Esc)' : 'Full-screen editor'} aria-label={expanded() ? 'Collapse editor' : 'Expand editor'} onClick={() => setExpanded(v => !v)}>
            {props.phone ? (expanded() ? <Minimize2 size={19}/> : <Maximize2 size={19}/>) : expanded() ? '⤡' : '⤢'}
          </button>
          <button
            type="button"
            class={`icon-btn ${voice.recording() ? 'btn-danger' : ''}`}
            style={voice.recording() ? { background: `rgba(248, 81, 73, ${0.22 + voice.audioLevel() * 0.55})` } : undefined}
            title={voice.recording() ? 'Stop recording' : 'Voice memo'}
            aria-label={voice.recording() ? 'Stop recording' : 'Record voice memo'}
            onClick={() => void voice.toggleMic()}
          >
            {voice.recording() ? fmtTimer(voice.recSec()) : props.phone ? <Mic size={21}/> : '🎙'}
          </button>
          <button
            type="button"
            class="btn btn-primary" aria-label="Send"
            style={{ 'min-height': '44px' }}
            disabled={props.disabled || sending() || (!voice.recording() && !text().trim() && !files().length)}
            onClick={() => void submit()}
          >
            {sending() ? '…' : props.phone ? <ArrowUp size={22} stroke-width={2.5}/> : 'Send'}
          </button>
        </div>
      </div>
    </div>
  )
}
