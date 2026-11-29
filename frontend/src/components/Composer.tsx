import { For, Show, createEffect, createSignal, on, onCleanup, untrack } from 'solid-js'
import { transcribeAudio, uploadFile } from '../api'
import { getInputHistory, pushInputHistory, resizeImage } from '../lib/attachments'

interface PendingAttachment {
  id: string
  name: string
  blob: Blob
  isImage: boolean
  previewUrl?: string
  uploadedPath?: string
}

export function Composer(props: {
  sessionId: string
  onSend: (targetSessionId: string, text: string, messageId: string) => Promise<void>
  onStop: () => void
  isWorking: boolean
  droppedFiles?: File[]
  onConsumedDrop?: () => void
}) {
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [recording, setRecording] = createSignal(false)
  const [recSec, setRecSec] = createSignal(0)
  const [failedAudio, setFailedAudio] = createSignal<Blob | null>(null)
  const [status, setStatus] = createSignal('')
  const [expanded, setExpanded] = createSignal(false)
  const [files, setFiles] = createSignal<PendingAttachment[]>([])
  const [lightbox, setLightbox] = createSignal<string | null>(null)
  const [histIdx, setHistIdx] = createSignal(-1)
  let savedDraft = ''
  let pendingSend: { sessionId: string; fingerprint: string; messageId: string } | null = null
  let taRef: HTMLTextAreaElement | undefined
  let fileInput: HTMLInputElement | undefined
  let recorder: MediaRecorder | null = null
  let recTimer: any = null
  let chunks: Blob[] = []

  function clearPreviews(list: PendingAttachment[]) {
    for (const f of list) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl)
  }

  onCleanup(() => {
    clearPreviews(untrack(files))
    clearInterval(recTimer)
  })

  createEffect(on(() => props.sessionId, (sid) => {
    const draft = localStorage.getItem(`feather3-draft-${sid}`) || ''
    clearPreviews(untrack(files))
    setText(draft)
    setFiles([])
    setStatus('')
    setFailedAudio(null)
    setHistIdx(-1)
  }))

  createEffect(() => {
    const dropped = props.droppedFiles
    if (dropped && dropped.length > 0) {
      void addFiles(dropped)
      props.onConsumedDrop?.()
    }
  })

  function resizeTextarea() {
    if (!taRef || expanded()) return
    taRef.style.height = 'auto'
    taRef.style.height = `${Math.min(180, taRef.scrollHeight)}px`
  }

  function updateText(val: string) {
    setText(val)
    if (val) localStorage.setItem(`feather3-draft-${props.sessionId}`, val)
    else localStorage.removeItem(`feather3-draft-${props.sessionId}`)
    resizeTextarea()
  }

  async function addFiles(list: FileList | File[] | null) {
    if (!list || !list.length) return
    const items = Array.from(list)
    const added: PendingAttachment[] = []
    for (const raw of items) {
      const isImage = raw.type.startsWith('image/')
      const blob = isImage ? await resizeImage(raw) : raw
      const name = raw.name || (isImage ? `pasted-${Date.now().toString(36)}.png` : 'attachment')
      added.push({
        id: crypto.randomUUID(),
        name,
        blob,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(blob) : undefined,
      })
    }
    setFiles(prev => [...prev, ...added])
  }

  function removeFile(id: string) {
    setFiles(prev => {
      const target = prev.find(x => x.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter(x => x.id !== id)
    })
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
      for (const f of Array.from(dt.files)) {
        if (f.type.startsWith('image/')) pastedImages.push(f)
      }
    }
    if (pastedImages.length) {
      e.preventDefault()
      void addFiles(pastedImages)
    }
  }

  async function runTranscribe(blob: Blob) {
    setStatus('Transcribing…')
    setFailedAudio(null)
    try {
      const transcript = await transcribeAudio(blob)
      if (transcript) updateText(text() ? `${text()} ${transcript}` : transcript)
      setStatus('')
    } catch (err: any) {
      setFailedAudio(blob)
      setStatus(err?.message || 'Transcription failed')
    }
  }

  async function toggleMic() {
    if (recording()) {
      recorder?.stop()
      setRecording(false)
      clearInterval(recTimer)
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      chunks = []
      recorder = new MediaRecorder(stream)
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop())
        const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' })
        if (blob.size) await runTranscribe(blob)
      }
      recorder.start(1000)
      setRecSec(0)
      const started = Date.now()
      recTimer = setInterval(() => setRecSec(Math.floor((Date.now() - started) / 1000)), 250)
      setRecording(true)
    } catch (err: any) {
      setStatus(err?.message || 'Mic unavailable')
    }
  }

  function handleKeyDown(e: KeyboardEvent) {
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

  async function submit() {
    const targetId = props.sessionId
    const val = text().trim()
    const pending = [...files()]
    if ((!val && !pending.length) || sending()) return
    const fp = `${val}::${pending.map(p => p.id).join(',')}`
    if (!pendingSend || pendingSend.sessionId !== targetId || pendingSend.fingerprint !== fp) {
      pendingSend = { sessionId: targetId, fingerprint: fp, messageId: crypto.randomUUID() }
    }
    const msgId = pendingSend.messageId
    setSending(true)
    setStatus('')
    try {
      const parts: string[] = val ? [val] : []
      for (const item of pending) {
        let uploadedPath = item.uploadedPath
        if (!uploadedPath) {
          if (props.sessionId === targetId) setStatus(`Uploading ${item.name}…`)
          const up = await uploadFile(item.blob, item.name, item.id)
          uploadedPath = up.path
          item.uploadedPath = uploadedPath
        }
        parts.push(item.isImage ? `[Attached image: ${uploadedPath}]` : `[Attached file: ${uploadedPath}] (${item.name})`)
      }
      await props.onSend(targetId, parts.join('\n'), msgId)
      pendingSend = null
      if (val) pushInputHistory(val)
      localStorage.removeItem(`feather3-draft-${targetId}`)
      clearPreviews(pending)
      if (props.sessionId === targetId) {
        setHistIdx(-1)
        setText('')
        setFiles([])
        setExpanded(false)
        setStatus('')
        resizeTextarea()
      }
    } catch (err: any) {
      if (props.sessionId === targetId) setStatus(err?.message || 'Send failed — tap Send to retry')
    } finally {
      setSending(false)
    }
  }

  const fmtTimer = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

  return (
    <div class={`composer ${expanded() ? 'composer-expanded' : ''}`}>
      <div class="composer-inner">
        <Show when={status() || failedAudio()}>
          <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'font-size': '12px', color: 'var(--warn)' }}>
            <span style={{ flex: '1' }}>{status()}</span>
            <Show when={failedAudio()}>{(blob) => (
              <>
                <button class="btn" style={{ 'min-height': '28px', padding: '2px 8px', 'font-size': '12px' }} onClick={() => runTranscribe(blob())}>Retry audio</button>
                <button class="btn btn-ghost" style={{ 'min-height': '28px', padding: '2px 8px', 'font-size': '12px' }} onClick={() => { setFailedAudio(null); setStatus('') }}>Dismiss</button>
              </>
            )}</Show>
          </div>
        </Show>

        <Show when={files().length > 0}>
          <div class="thumb-strip">
            <For each={files()}>{(f) => (
              <Show when={f.isImage && f.previewUrl} fallback={
                <span class="chip">
                  📎 {f.name}
                  <button class="btn-ghost" style={{ border: 'none', cursor: 'pointer', padding: '0 4px' }} onClick={() => removeFile(f.id)}>×</button>
                </span>
              }>
                <div class="thumb-item">
                  <img src={f.previewUrl} alt={f.name} onClick={() => setLightbox(f.previewUrl!)} />
                  <button class="thumb-rm" aria-label="Remove image" onClick={() => removeFile(f.id)}>×</button>
                </div>
              </Show>
            )}</For>
          </div>
        </Show>

        <div class="composer-row">
          <input type="file" multiple ref={fileInput} style={{ display: 'none' }}
            onChange={e => { void addFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
          <button class="btn btn-icon" aria-label="Attach file" title="Attach file or photo (or paste / drop)" onClick={() => fileInput?.click()}>📎</button>
          <button class={`btn btn-icon ${recording() ? 'btn-danger' : ''}`} aria-label="Voice memo" title="Voice memo" onClick={toggleMic}>
            {recording() ? fmtTimer(recSec()) : '🎙'}
          </button>
          <textarea
            ref={taRef}
            class="composer-textarea"
            rows={expanded() ? 8 : 1}
            enterkeyhint="send"
            placeholder={recording() ? `Recording ${fmtTimer(recSec())}…` : 'Message…'}
            value={text()}
            onInput={e => updateText(e.currentTarget.value)}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
          />
          <button class="btn btn-icon btn-ghost composer-expand-btn" aria-label="Expand composer" title={expanded() ? 'Collapse' : 'Expand'} onClick={() => setExpanded(!expanded())}>
            {expanded() ? '⤡' : '⤢'}
          </button>
          <button class="btn btn-primary" style={{ 'min-height': '42px', padding: '0 14px' }} disabled={sending()} onClick={submit}>
            {sending() ? '…' : 'Send'}
          </button>
        </div>
      </div>

      <Show when={lightbox()}>{(src) => (
        <div class="modal-backdrop" onClick={() => setLightbox(null)}>
          <img src={src()} style={{ 'max-width': '95vw', 'max-height': '90vh', 'border-radius': '10px' }} />
        </div>
      )}</Show>
    </div>
  )
}
