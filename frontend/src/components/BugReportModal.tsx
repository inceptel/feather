import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { Icon } from './Icon'
import { agentTitle } from '../lib/agentLabel'
import { fileBugReport, uploadFile, type AgentInfo } from '../api'
import { resizeImage } from '../lib/attachments'
import { captureScreenBlob, collectBugContext, type BugContext } from '../lib/bugCapture'
import { extractPastedImages, readClipboardMedia } from '../lib/composerUtils'

export interface BugDraftState {
  screenshot: Blob | null
  captureError: string | null
  context: BugContext
}

export interface FiledBugNotice {
  sessionId: string
  title: string
}

export function BugReportModal(props: {
  draft: BugDraftState | null
  agents: AgentInfo[]
  onClose: () => void
  onFiled: (notice: FiledBugNotice) => void
}) {
  const [shotBlob, setShotBlob] = createSignal<Blob | null>(null)
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null)
  const [captureErr, setCaptureErr] = createSignal<string | null>(null)
  const [note, setNote] = createSignal('')
  const [agent, setAgent] = createSignal('')
  const [submitting, setSubmitting] = createSignal(false)
  const [retaking, setRetaking] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [error, setError] = createSignal('')

  let fileInputRef: HTMLInputElement | undefined
  let noteRef: HTMLTextAreaElement | undefined
  let requestId = ''
  let currentPreviewUrl: string | null = null

  function setScreenshot(blob: Blob | null) {
    if (currentPreviewUrl) URL.revokeObjectURL(currentPreviewUrl)
    currentPreviewUrl = blob ? URL.createObjectURL(blob) : null
    setShotBlob(blob)
    setPreviewUrl(currentPreviewUrl)
  }

  onCleanup(() => {
    if (currentPreviewUrl) { URL.revokeObjectURL(currentPreviewUrl); currentPreviewUrl = null }
  })

  createEffect(() => {
    const d = props.draft
    if (!d) {
      setScreenshot(null)
      return
    }
    requestId = crypto.randomUUID()
    setScreenshot(d.screenshot)
    setCaptureErr(d.captureError)
    setNote('')
    setAgent('')
    setSubmitting(false)
    setStatus('')
    setError('')
    queueMicrotask(() => noteRef?.focus())

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting()) { e.preventDefault(); props.onClose() }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => window.removeEventListener('keydown', onKey))
  })

  async function applyPickedFile(file: File | null | undefined) {
    if (!file) return
    setError('')
    setCaptureErr(null)
    const resized = file.type.startsWith('image/') ? await resizeImage(file, 1600) : file
    setScreenshot(resized)
  }

  async function retakeScreenshot() {
    if (retaking() || submitting()) return
    setRetaking(true)
    setError('')
    try {
      const res = await captureScreenBlob()
      setScreenshot(res.blob)
      setCaptureErr(res.error)
    } finally {
      setRetaking(false)
    }
  }

  function handlePaste(e: ClipboardEvent) {
    const imgs = extractPastedImages(e.clipboardData)
    if (!imgs.length) return
    e.preventDefault()
    void applyPickedFile(imgs[0])
  }

  async function pasteFromClipboard() {
    if (submitting()) return
    const res = await readClipboardMedia(undefined, { imagesOnly: true })
    if (res.files.length) void applyPickedFile(res.files[0])
    else if (res.error) setError(res.error)
    else setError('No image found in clipboard')
  }

  async function submit() {
    const d = props.draft
    if (!d || submitting()) return
    const cleanNote = note().trim()
    const blob = shotBlob()
    if (!cleanNote && !blob) {
      setError('Add a short note or attach a screenshot first.')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      let screenshotPath: string | null = null
      if (blob) {
        setStatus('Uploading screenshot…')
        const name = `bug-${Date.now().toString(36)}.png`
        const up = await uploadFile(blob, name, requestId || crypto.randomUUID())
        screenshotPath = up.path
      }
      setStatus('Opening bug chat & Inbox card…')
      const res = await fileBugReport({
        note: cleanNote,
        screenshotPath,
        context: d.context as unknown as Record<string, unknown>,
        agent: agent() || undefined,
        requestId,
      })
      props.onClose()
      props.onFiled({ sessionId: res.session.id, title: res.session.title })
    } catch (err: any) {
      setError(err?.message || 'Failed to file bug report')
    } finally {
      setSubmitting(false)
      setStatus('')
    }
  }

  const availableAgents = () => props.agents.filter(a => a.available)

  return (
    <Show when={props.draft}>{(d) => (
      <div class="modal-backdrop" data-bug-ignore="true" onClick={() => { if (!submitting()) props.onClose() }}>
        <div
          class="modal-box bug-modal"
          role="dialog"
          aria-modal="true"
          aria-label="File bug report"
          onClick={e => e.stopPropagation()}
          onPaste={handlePaste}
        >
          <div class="bug-modal-head">
            <strong>File Bug Report</strong>
            <button type="button" class="btn btn-icon btn-ghost" aria-label="Close" disabled={submitting()} onClick={props.onClose}><Icon name="close" size={18}/></button>
          </div>

          <div class="bug-shot-frame">
            <Show when={previewUrl()} fallback={
              <div class="bug-shot-empty">
                {captureErr() ? `Auto-capture failed (${captureErr()}). Pick or paste a screenshot.` : 'No screenshot attached.'}
              </div>
            }>{(src) => (
              <img class="bug-shot-img" src={src()} alt="Captured bug screenshot" />
            )}</Show>
          </div>

          <div class="bug-shot-tools">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={e => { void applyPickedFile(e.currentTarget.files?.[0]); e.currentTarget.value = '' }}
            />
            <button type="button" class="btn" disabled={retaking() || submitting()} onClick={() => void retakeScreenshot()}>
              <Icon name="refresh" size={15}/>{retaking() ? 'Capturing…' : 'Retake'}
            </button>
            <button type="button" class="btn" disabled={submitting()} onClick={() => void pasteFromClipboard()}>
              <Icon name="paste" size={15}/>Paste
            </button>
            <button type="button" class="btn" disabled={submitting()} onClick={() => fileInputRef?.click()}>
              <Icon name="image" size={15}/>Pick photo
            </button>
            <Show when={shotBlob()}>
              <button type="button" class="btn btn-ghost" disabled={submitting()} onClick={() => setScreenshot(null)}>
                Remove
              </button>
            </Show>
          </div>

          <textarea
            ref={noteRef}
            class="bug-note"
            placeholder="What went wrong? (optional — screenshot & screen context are already attached)"
            value={note()}
            disabled={submitting()}
            onInput={e => setNote(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit() } }}
          />

          <div class="bug-meta-row">
            <span>
              {d().context.route} · {d().context.viewport || 'viewport'}
              {d().context.recentErrors.length ? ` · ${d().context.recentErrors.length} err` : ''}
            </span>
            <Show when={availableAgents().length > 0}>
              <select
                class="bug-agent-select"
                aria-label="Bug chat agent"
                value={agent()}
                disabled={submitting()}
                onChange={e => setAgent(e.currentTarget.value)}
              >
                <option value="">Default agent</option>
                <For each={availableAgents()}>{(a) => (
                  <option value={a.id}>{agentTitle(a.label)}</option>
                )}</For>
              </select>
            </Show>
          </div>

          <Show when={error()}><div class="bug-error" role="alert">{error()}</div></Show>

          <div class="modal-actions">
            <button type="button" class="btn" disabled={submitting()} onClick={props.onClose}>Cancel</button>
            <button type="button" class="btn btn-primary" disabled={submitting()} onClick={() => void submit()}>
              {submitting() ? (status() || 'Filing…') : 'File Bug'}
            </button>
          </div>
        </div>
      </div>
    )}</Show>
  )
}

export function BugFiledToast(props: {
  notice: FiledBugNotice | null
  onOpenChat: (id: string) => void
  onOpenInbox: () => void
  onDismiss: () => void
}) {
  return (
    <Show when={props.notice}>{(n) => (
      <div class="bug-toast" role="status" data-bug-ignore="true">
        <span class="bug-toast-text">Filed: {n().title}</span>
        <button type="button" class="btn btn-primary" onClick={() => { props.onDismiss(); props.onOpenChat(n().sessionId) }}>
          Open chat<Icon name="open" size={15}/>
        </button>
        <button type="button" class="btn" onClick={() => { props.onDismiss(); props.onOpenInbox() }}>
          Inbox
        </button>
        <button type="button" class="btn btn-icon btn-ghost" aria-label="Dismiss" onClick={props.onDismiss}><Icon name="close" size={18}/></button>
      </div>
    )}</Show>
  )
}

export function createBugReporter(opts: {
  getRouteKind: () => string
  getSessionId: () => string | null
  getSessionTitle: () => string | null
  buildVersion: string
  onFiled?: () => void
}) {
  const [capturing, setCapturing] = createSignal(false)
  const [draft, setDraft] = createSignal<BugDraftState | null>(null)
  const [notice, setNotice] = createSignal<FiledBugNotice | null>(null)
  let toastTimer: ReturnType<typeof setTimeout> | undefined

  async function capture() {
    if (capturing()) return
    setCapturing(true)
    try {
      const context = collectBugContext({
        routeKind: opts.getRouteKind(),
        sourceSessionId: opts.getSessionId(),
        sourceChatTitle: opts.getSessionTitle(),
        buildVersion: opts.buildVersion,
      })
      const shot = await captureScreenBlob()
      setDraft({ screenshot: shot.blob, captureError: shot.error, context })
    } finally {
      setCapturing(false)
    }
  }

  function handleFiled(n: FiledBugNotice) {
    clearTimeout(toastTimer)
    setNotice(n)
    toastTimer = setTimeout(() => setNotice(null), 9000)
    opts.onFiled?.()
  }

  function dismissNotice() {
    clearTimeout(toastTimer)
    setNotice(null)
  }

  onCleanup(() => clearTimeout(toastTimer))

  return {
    capturing,
    draft,
    notice,
    capture,
    close: () => setDraft(null),
    handleFiled,
    dismissNotice,
  }
}
