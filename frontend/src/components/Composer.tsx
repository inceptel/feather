import { For, Show, createEffect, createSignal } from 'solid-js'
import { transcribeAudio, uploadFile } from '../api'

interface PendingAttachment {
  id: string
  name: string
  file: File
  isImage: boolean
}

export function Composer(props: {
  sessionId: string
  onSend: (text: string) => Promise<void>
  onStop: () => void
  isActive: boolean
}) {
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [recording, setRecording] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [files, setFiles] = createSignal<PendingAttachment[]>([])
  let taRef: HTMLTextAreaElement | undefined
  let fileInput: HTMLInputElement | undefined
  let recorder: MediaRecorder | null = null
  let chunks: Blob[] = []

  createEffect(() => {
    const draft = localStorage.getItem(`feather3-draft-${props.sessionId}`) || ''
    setText(draft)
    setFiles([])
    setStatus('')
  })

  function updateText(val: string) {
    setText(val)
    if (val) localStorage.setItem(`feather3-draft-${props.sessionId}`, val)
    else localStorage.removeItem(`feather3-draft-${props.sessionId}`)
    if (taRef) {
      taRef.style.height = 'auto'
      taRef.style.height = `${Math.min(180, taRef.scrollHeight)}px`
    }
  }

  function addFiles(list: FileList | null) {
    if (!list?.length) return
    const next = Array.from(list).map(file => ({
      id: crypto.randomUUID(),
      name: file.name,
      file,
      isImage: file.type.startsWith('image/'),
    }))
    setFiles(prev => [...prev, ...next])
  }

  async function toggleMic() {
    if (recording()) {
      recorder?.stop()
      setRecording(false)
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
        if (!blob.size) return
        setStatus('Transcribing…')
        try {
          const transcript = await transcribeAudio(blob)
          if (transcript) updateText(text() ? `${text()} ${transcript}` : transcript)
          setStatus('')
        } catch (err: any) {
          setStatus(err?.message || 'Transcription failed')
        }
      }
      recorder.start()
      setRecording(true)
    } catch (err: any) {
      setStatus(err?.message || 'Mic unavailable')
    }
  }

  async function submit() {
    const val = text().trim()
    const pending = files()
    if ((!val && !pending.length) || sending()) return
    setSending(true)
    setStatus('')
    try {
      const parts: string[] = val ? [val] : []
      for (const item of pending) {
        setStatus(`Uploading ${item.name}…`)
        const up = await uploadFile(item.file, item.name, item.id)
        parts.push(item.isImage ? `[Attached image: ${up.path}]` : `[Attached file: ${up.path}] (${item.name})`)
      }
      await props.onSend(parts.join('\n'))
      updateText('')
      setFiles([])
      setStatus('')
    } catch (err: any) {
      setStatus(err?.message || 'Send failed')
    } finally {
      setSending(false)
    }
  }

  return (
    <div class="composer">
      <div class="composer-inner">
        <Show when={status()}>
          <div style={{ 'font-size': '12px', color: 'var(--warn)' }}>{status()}</div>
        </Show>
        <Show when={files().length > 0}>
          <div class="chip-row">
            <For each={files()}>{(f) => (
              <span class="chip">
                {f.isImage ? '🖼' : '📎'} {f.name}
                <button class="btn-ghost" style={{ border: 'none', cursor: 'pointer', padding: '0 4px' }}
                  onClick={() => setFiles(prev => prev.filter(x => x.id !== f.id))}>×</button>
              </span>
            )}</For>
          </div>
        </Show>
        <div class="composer-row">
          <input type="file" multiple ref={fileInput} style={{ display: 'none' }}
            onChange={e => { addFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
          <button class="btn btn-icon" aria-label="Attach file" title="Attach file or photo" onClick={() => fileInput?.click()}>📎</button>
          <button class={`btn btn-icon ${recording() ? 'btn-danger' : ''}`} aria-label="Voice memo" title="Voice memo" onClick={toggleMic}>
            {recording() ? '■' : '🎙'}
          </button>
          <textarea
            ref={taRef}
            class="composer-textarea"
            rows={1}
            placeholder="Message…"
            value={text()}
            onInput={e => updateText(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void submit() } }}
          />
          <Show when={props.isActive}>
            <button class="btn btn-danger btn-icon" aria-label="Interrupt" title="Interrupt (Ctrl+C)" onClick={props.onStop}>⏹</button>
          </Show>
          <button class="btn btn-primary" style={{ 'min-height': '44px', padding: '0 16px' }} disabled={sending()} onClick={submit}>
            {sending() ? '…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  )
}
