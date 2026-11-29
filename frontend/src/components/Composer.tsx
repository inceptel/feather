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
import { createSpinGestureDetector, motionEventToSpinSample } from '../lib/spinGesture'
import { VoiceMotionBar, type MotionChartPoint, type TossCalibrationStats } from './VoiceMotionBar'

interface Props {
  sessionId: string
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

const HISTORY_KEY = 'feather3-input-history'
const AUDIO_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']

function getInputHistory(): string[] {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') } catch { return [] }
}
function pushInputHistory(text: string) {
  const clean = text.trim()
  if (!clean) return
  const h = getInputHistory().filter(x => x !== clean)
  h.push(clean)
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-50))) } catch {}
}

function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  return AUDIO_MIMES.find(m => MediaRecorder.isTypeSupported(m)) || ''
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export function Composer(props: Props) {
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [expanded, setExpanded] = createSignal(false)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [recording, setRecording] = createSignal(false)
  const [recSec, setRecSec] = createSignal(0)
  const [audioLevel, setAudioLevel] = createSignal(0)
  const [status, setStatus] = createSignal('')
  const [files, setFiles] = createSignal<PendingAttachment[]>([])
  const [failedAudio, setFailedAudio] = createSignal<MediaOutboxRecord | null>(null)
  const [histIdx, setHistIdx] = createSignal(-1)
  const [dragActive, setDragActive] = createSignal(false)

  // Spin / toss-to-send motion state
  const [spinState, setSpinState] = createSignal<'off' | 'calibrating' | 'armed' | 'denied' | 'unsupported'>('off')
  const [motionPeakDps, setMotionPeakDps] = createSignal(0)
  const [motionDegrees, setMotionDegrees] = createSignal(0)
  const [motionSeries, setMotionSeries] = createSignal<MotionChartPoint[]>([])
  const [tossCal, setTossCal] = createSignal(false)
  const [calStats, setCalStats] = createSignal<TossCalibrationStats>({ maxPeakDps: 0, maxDegrees: 0, hits: 0 })

  let savedDraft = ''
  let taRef: HTMLTextAreaElement | undefined
  let fileInputRef: HTMLInputElement | undefined
  let recorder: MediaRecorder | null = null
  let recChunks: Blob[] = []
  let recTimer: ReturnType<typeof setInterval> | undefined
  let recOriginSessionId = ''
  let sendAfterStop = false
  let audioCtx: AudioContext | null = null
  let levelRaf = 0
  let pendingSend: { sessionId: string; fingerprint: string; messageId: string } | null = null
  const spinDetector = createSpinGestureDetector()
  let motionListener: ((ev: DeviceMotionEvent) => void) | null = null
  let calHitActive = false

  function clearPreviews(list: PendingAttachment[]) {
    for (const item of list) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
  }

  function resizeTextarea() {
    if (!taRef || expanded()) return
    taRef.style.height = 'auto'
    taRef.style.height = `${Math.min(180, taRef.scrollHeight)}px`
  }

  function updateText(val: string, sid = props.sessionId) {
    if (sid === props.sessionId) {
      setText(val)
      resizeTextarea()
    }
    if (val) localStorage.setItem(`feather3-draft-${sid}`, val)
    else localStorage.removeItem(`feather3-draft-${sid}`)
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
            id: r.id,
            name: r.name,
            blob: r.blob,
            isImage: isImg,
            previewUrl: isImg ? URL.createObjectURL(r.blob) : undefined,
            uploadedPath: r.uploadedPath,
            failed: r.status === 'failed',
            error: r.error,
          })
        }
      }
      if (restoredFiles.length) setFiles(restoredFiles)
      if (restoredAudio) {
        setFailedAudio(restoredAudio)
        setStatus(restoredAudio.error || 'Recovered unsent voice memo — tap Retry or Download')
      }
    } catch { /* IndexedDB unavailable (private mode) */ }
  }

  createEffect(on(() => props.sessionId, (sid) => {
    const draft = localStorage.getItem(`feather3-draft-${sid}`) || ''
    setText(draft)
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

  function stopMotion() {
    if (motionListener) { window.removeEventListener('devicemotion', motionListener); motionListener = null }
    spinDetector.reset()
    calHitActive = false
    setSpinState('off')
    setMotionSeries([])
    setMotionPeakDps(0)
    setMotionDegrees(0)
  }

  function stopAudioMeter() {
    if (levelRaf) { cancelAnimationFrame(levelRaf); levelRaf = 0 }
    if (audioCtx) { void audioCtx.close().catch(() => {}); audioCtx = null }
    setAudioLevel(0)
  }

  async function startMotion() {
    if (!window.isSecureContext || !('DeviceMotionEvent' in window)) { setSpinState('unsupported'); return }
    const Ctor = window.DeviceMotionEvent as typeof DeviceMotionEvent & { requestPermission?: () => Promise<PermissionState> }
    if (typeof Ctor.requestPermission === 'function') {
      try {
        const perm = await Ctor.requestPermission()
        if (perm !== 'granted') { setSpinState('denied'); return }
      } catch { setSpinState('denied'); return }
    }
    spinDetector.reset()
    setSpinState('calibrating')
    motionListener = (ev: DeviceMotionEvent) => {
      const calibratingToss = tossCal()
      const res = spinDetector.sample(motionEventToSpinSample(ev, performance.now()), { commitTrigger: !calibratingToss })
      setMotionPeakDps(res.peakDps)
      setMotionDegrees(res.integratedDegrees)
      setMotionSeries(prev => [...prev.slice(-39), { peakDps: res.peakDps, degrees: res.integratedDegrees }])
      if (res.status === 'armed' && spinState() !== 'armed') setSpinState('armed')
      if (calibratingToss) {
        if (res.triggered && !calHitActive) {
          calHitActive = true
          setCalStats(s => ({ maxPeakDps: Math.max(s.maxPeakDps, res.peakDps), maxDegrees: Math.max(s.maxDegrees, res.integratedDegrees), hits: s.hits + 1 }))
        } else {
          if (!res.triggered) calHitActive = false
          setCalStats(s => ({ ...s, maxPeakDps: Math.max(s.maxPeakDps, res.peakDps), maxDegrees: Math.max(s.maxDegrees, res.integratedDegrees) }))
        }
      } else if (res.triggered && recording() && !sendAfterStop) {
        triggerStopAndSend()
      }
    }
    window.addEventListener('devicemotion', motionListener)
  }

  function startAudioMeter(stream: MediaStream) {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) return
      audioCtx = new Ctx()
      const src = audioCtx.createMediaStreamSource(stream)
      const analyser = audioCtx.createAnalyser()
      analyser.fftSize = 256
      src.connect(analyser)
      const buf = new Uint8Array(analyser.frequencyBinCount)
      const loop = () => {
        analyser.getByteTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d }
        setAudioLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4))
        levelRaf = requestAnimationFrame(loop)
      }
      levelRaf = requestAnimationFrame(loop)
    } catch { /* audio meter is optional */ }
  }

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
      const rec: PendingAttachment = { id, name, blob, isImage, previewUrl: isImage ? URL.createObjectURL(blob) : undefined }
      added.push(rec)
      void putMediaRecord({ id, boxId: 'local', sessionId: originId, name, kind: isImage ? 'image' : 'file', status: 'draft', blob }).catch(() => {})
    }
    if (props.sessionId === originId) setFiles(prev => [...prev, ...added])
  }

  function removeFile(id: string) {
    setFiles(prev => {
      const target = prev.find(x => x.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter(x => x.id !== id)
    })
    void deleteMediaRecord(id).catch(() => {})
  }

  function handlePaste(e: ClipboardEvent) {
    const dt = e.clipboardData
    if (!dt) return
    const pastedImages: File[] = []
    if (dt.items) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile()
          if (f) pastedImages.push(new File([f], f.name || `pasted-${Date.now().toString(36)}.png`, { type: f.type || 'image/png' }))
        }
      }
    }
    if (!pastedImages.length && dt.files?.length) {
      for (const f of Array.from(dt.files)) if (f.type.startsWith('image/')) pastedImages.push(f)
    }
    if (pastedImages.length) { e.preventDefault(); void addFiles(pastedImages) }
  }

  async function processAudioRecord(record: MediaOutboxRecord) {
    const originId = record.sessionId
    await withMediaRecordClaim(record.id, async () => {
      if (record.blob.size < MIN_AUDIO_BYTES) {
        const msg = 'Recording too short (< 1 KB)'
        await patchMediaRecord(record.id, { status: 'failed', error: msg }).catch(() => {})
        if (props.sessionId === originId) { setFailedAudio({ ...record, status: 'failed', error: msg }); setStatus(msg) }
        return
      }
      if (record.blob.size > MAX_AUDIO_BYTES) {
        const msg = 'Recording exceeds 25 MB transcription limit — tap Download to save'
        await patchMediaRecord(record.id, { status: 'failed', error: msg }).catch(() => {})
        if (props.sessionId === originId) { setFailedAudio({ ...record, status: 'failed', error: msg }); setStatus(msg) }
        return
      }
      if (props.sessionId === originId) { setStatus('Transcribing…'); setFailedAudio(null) }
      try {
        const transcript = record.transcript || await transcribeAudio(record.blob, a => {
          if (props.sessionId === originId) setStatus(a > 1 ? `Transcribing · ${a}/3…` : 'Transcribing…')
        })
        if (!transcript) throw new Error('No speech detected')
        await patchMediaRecord(record.id, { status: 'delivered', transcript, error: undefined }).catch(() => {})
        if (record.autoSend) {
          const baseDraft = (record.draftText || '').trim()
          const combined = [baseDraft, transcript].filter(Boolean).join(' ')
          await sendPayload(originId, combined, props.sessionId === originId ? [...files()] : [])
          await deleteMediaRecord(record.id).catch(() => {})
        } else {
          const curDraft = props.sessionId === originId ? text() : (localStorage.getItem(`feather3-draft-${originId}`) || '')
          updateText(curDraft ? `${curDraft} ${transcript}` : transcript, originId)
          if (props.sessionId === originId) setStatus('')
          await deleteMediaRecord(record.id).catch(() => {})
        }
      } catch (err: any) {
        const msg = err?.message || 'Transcription failed'
        const failed = { ...record, status: 'failed', error: msg }
        await patchMediaRecord(record.id, { status: 'failed', error: msg }).catch(() => {})
        if (props.sessionId === originId) { setFailedAudio(failed); setStatus(msg) }
      }
    })
  }

  function triggerStopAndSend() {
    sendAfterStop = true
    stopMotion()
    stopAudioMeter()
    setRecording(false)
    clearInterval(recTimer)
    try { recorder?.stop() } catch {}
  }

  async function toggleMic() {
    if (recording()) {
      sendAfterStop = false
      stopMotion()
      stopAudioMeter()
      setRecording(false)
      clearInterval(recTimer)
      try { recorder?.stop() } catch {}
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      recOriginSessionId = props.sessionId
      recChunks = []
      sendAfterStop = false
      const mimeType = pickAudioMime()
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data) }
      recorder.onerror = () => { try { recorder?.stop() } catch {} }
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop())
        stopMotion()
        stopAudioMeter()
        const autoSend = sendAfterStop
        sendAfterStop = false
        const originId = recOriginSessionId
        const blob = new Blob(recChunks, { type: recorder?.mimeType || mimeType || 'audio/webm' })
        if (!blob.size) return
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
        await putMediaRecord(rec).catch(() => {})
        await processAudioRecord(rec)
      }
      recorder.start(1000)
      setRecSec(0)
      const started = Date.now()
      recTimer = setInterval(() => setRecSec(Math.floor((Date.now() - started) / 1000)), 250)
      setRecording(true)
      startAudioMeter(stream)
      void startMotion()
    } catch (err: any) {
      setStatus(err?.message || 'Mic unavailable')
    }
  }

  async function sendPayload(targetId: string, val: string, pending: PendingAttachment[]) {
    if ((!val && !pending.length) || sending()) return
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
          void patchMediaRecord(item.id, { status: 'uploaded', uploadedPath }).catch(() => {})
        }
        parts.push(item.isImage ? `[Attached image: ${uploadedPath}]` : `[Attached file: ${uploadedPath}] (${item.name})`)
      }
      await props.onSend(targetId, parts.join('\n'), msgId)
      pendingSend = null
      if (val) pushInputHistory(val)
      for (const item of pending) void deleteMediaRecord(item.id).catch(() => {})
      clearPreviews(pending)
      if (props.sessionId === targetId) {
        // Preserve any new edits the user typed while this send was in flight!
        if (text() === textBeforeSend || text().trim() === val) {
          setText('')
          localStorage.removeItem(`feather3-draft-${targetId}`)
        }
        setHistIdx(-1)
        setFiles([])
        setExpanded(false)
        setHistoryOpen(false)
        setStatus('')
        resizeTextarea()
        taRef?.blur() // Dismiss iOS software keyboard after send
      } else {
        localStorage.removeItem(`feather3-draft-${targetId}`)
      }
    } catch (err: any) {
      for (const item of pending) {
        if (!item.uploadedPath) void patchMediaRecord(item.id, { status: 'failed', error: err?.message }).catch(() => {})
      }
      if (props.sessionId === targetId) setStatus(err?.message || 'Send failed — tap Send to retry')
    } finally {
      setSending(false)
    }
  }

  async function submit() {
    // One-tap Send while recording: stop mic, transcribe, fold draft + attachments, and send!
    if (recording()) {
      triggerStopAndSend()
      return
    }
    await sendPayload(props.sessionId, text().trim(), [...files()])
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && expanded()) { e.preventDefault(); setExpanded(false); return }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      void submit()
      return
    }
    const el = taRef
    if (!el) return
    if (e.key === 'ArrowUp' && el.selectionStart === 0 && el.selectionEnd === 0) {
      const h = getInputHistory()
      if (!h.length) return
      if (histIdx() === -1) savedDraft = text()
      const next = histIdx() === -1 ? h.length - 1 : Math.max(0, histIdx() - 1)
      setHistIdx(next)
      updateText(h[next])
      e.preventDefault()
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
    const onOnline = () => {
      const memo = failedAudio()
      if (memo && isRetryableVoiceMemo(memo)) void processAudioRecord(memo)
    }
    window.addEventListener('online', onOnline)
    onCleanup(() => {
      window.removeEventListener('online', onOnline)
      clearInterval(recTimer)
      stopMotion()
      stopAudioMeter()
      clearPreviews(files())
    })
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
        <Show when={dragActive()}>
          <div class="drop-banner">Drop images or files to attach</div>
        </Show>

        <VoiceMotionBar
          active={recording()}
          spinState={spinState()}
          peakDps={motionPeakDps()}
          degrees={motionDegrees()}
          series={motionSeries()}
          calibrating={tossCal()}
          calStats={calStats()}
          onToggleCal={() => { setTossCal(v => !v); setCalStats({ maxPeakDps: 0, maxDegrees: 0, hits: 0 }); spinDetector.reset() }}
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
                <button class="btn btn-ghost" style={{ 'min-height': '32px', padding: '4px 10px', 'font-size': '12px' }} onClick={() => { void deleteMediaRecord(memo().id).catch(() => {}); setFailedAudio(null); setStatus('') }}>Dismiss</button>
              </>
            )}</Show>
          </div>
        </Show>

        <Show when={files().length > 0}>
          <div class="attach-strip">
            <For each={files()}>{(f) => (
              <span class="attach-chip">
                <Show when={f.previewUrl} fallback={<span>📎</span>}>
                  <img class="attach-thumb" src={f.previewUrl} alt={f.name} />
                </Show>
                <span class="attach-name">{f.name}</span>
                <Show when={f.failed}>
                  <button type="button" class="attach-x" title="Download local copy" onClick={() => downloadBlob(f.blob, f.name)}>⬇</button>
                </Show>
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
              <button type="button" class="history-item" onClick={() => { updateText(item); setHistoryOpen(false); taRef?.focus() }}>
                {item.slice(0, 140)}
              </button>
            )}</For>
          </div>
        </Show>

        <div class="composer-row">
          <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }} onChange={e => { void addFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
          <button type="button" class="icon-btn" title="Attach files or images" aria-label="Attach files" onClick={() => fileInputRef?.click()}>+</button>
          <button
            type="button"
            class="icon-btn"
            title="Sent message history"
            aria-label="Sent message history"
            onClick={() => setHistoryOpen(v => !v)}
          >↑</button>
          <textarea
            ref={taRef}
            class="composer-input"
            rows={expanded() ? 14 : 1}
            enterkeyhint="send"
            placeholder={recording() ? `Recording ${fmtTimer(recSec())} — tap Send to send now` : 'Message… (paste or drop images)'}
            value={text()}
            disabled={props.disabled}
            onInput={e => updateText(e.currentTarget.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
          <button
            type="button"
            class="icon-btn"
            title={expanded() ? 'Collapse editor (Esc)' : 'Full-screen editor'}
            aria-label={expanded() ? 'Collapse editor' : 'Expand editor'}
            onClick={() => setExpanded(v => !v)}
          >
            {expanded() ? '⤡' : '⤢'}
          </button>
          <button
            type="button"
            class={`icon-btn ${recording() ? 'btn-danger' : ''}`}
            style={recording() ? { background: `rgba(248, 81, 73, ${0.22 + audioLevel() * 0.55})` } : undefined}
            title={recording() ? 'Stop recording' : 'Voice memo'}
            aria-label={recording() ? 'Stop recording' : 'Record voice memo'}
            onClick={() => void toggleMic()}
          >
            {recording() ? fmtTimer(recSec()) : '🎙'}
          </button>
          <button
            type="button"
            class="btn btn-primary"
            style={{ 'min-height': '44px' }}
            disabled={props.disabled || sending() || (!recording() && !text().trim() && !files().length)}
            onClick={() => void submit()}
          >
            {sending() ? '…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  )
}
