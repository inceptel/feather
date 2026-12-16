import { For, Show, createSignal, onCleanup } from 'solid-js'
import { sendInboxVoiceCommand, transcribeAudio, type InboxVoiceResult } from '../api'
import { resizeImage } from '../lib/attachments'
import { captureScreenBlob } from '../lib/bugCapture'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'

async function captureCompactScreenDataUrl(): Promise<string | null> {
  try {
    const cap = await captureScreenBlob()
    if (!cap.blob) return null
    const small = await resizeImage(cap.blob, 760)
    return await new Promise<string | null>((resolve) => {
      const fr = new FileReader()
      fr.onload = () => {
        const res = typeof fr.result === 'string' ? fr.result : null
        resolve(res && res.length <= 360_000 ? res : null)
      }
      fr.onerror = () => resolve(null)
      fr.readAsDataURL(small)
    })
  } catch {
    return null
  }
}

export function InboxHotMicBar(props: {
  selectedCardId: string | null
  activeTabLabel: string
  getVisibleCardIds: () => string[]
  onExecuted: (res: InboxVoiceResult) => Promise<void>
  onUndoIds: (ids: string[]) => Promise<void>
}) {
  const [text, setText] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [speakBack, setSpeakBack] = createSignal(true)
  const [visionOn, setVisionOn] = createSignal(true)
  const [lastRes, setLastRes] = createSignal<InboxVoiceResult | null>(null)

  function speak(msg: string) {
    if (!speakBack() || !msg || typeof window === 'undefined' || !('speechSynthesis' in window)) return
    try {
      window.speechSynthesis.cancel()
      const u = new SpeechSynthesisUtterance(msg)
      u.rate = 1.08
      window.speechSynthesis.speak(u)
    } catch { /* speech synthesis optional */ }
  }

  async function runCommand(raw: string) {
    const clean = raw.trim()
    if (!clean || busy()) return
    setBusy(true)
    const visibleCardIds = props.getVisibleCardIds()
    setStatus(visionOn() ? 'Snapping screen & running tools…' : 'Running tools…')
    try {
      const screenImage = visionOn() ? await captureCompactScreenDataUrl() : null
      const res = await sendInboxVoiceCommand({
        text: clean,
        selectedCardId: props.selectedCardId,
        activeTab: props.activeTabLabel,
        visibleCardIds,
        screenImage,
      })
      setLastRes(res)
      setText('')
      setStatus('')
      await props.onExecuted(res)
      speak(res.spokenReply)
    } catch (err: any) {
      setStatus(err?.message || 'Voice command failed')
    } finally {
      setBusy(false)
    }
  }

  const voice = createVoiceRecorder({
    getSessionId: () => 'inbox-hot-mic',
    onError: (msg) => setStatus(msg),
    onCaptured: async (blob) => {
      setBusy(true)
      setStatus('Transcribing…')
      try {
        const transcript = await transcribeAudio(blob)
        if (!transcript) { setStatus('Heard silence — try again'); setBusy(false); return }
        setBusy(false)
        await runCommand(transcript)
      } catch (err: any) {
        setStatus(err?.message || 'Transcription failed')
        setBusy(false)
      }
    },
  })

  onCleanup(() => voice.cleanup())

  function handleMicTap() {
    if (voice.recording()) {
      voice.stopAndSend()
      return
    }
    setStatus('')
    void voice.toggleMic()
  }

  function handleSubmit(e: Event) {
    e.preventDefault()
    if (voice.recording()) { voice.stopAndSend(); return }
    void runCommand(text())
  }

  return (
    <div class="imsg-hotmic-dock" data-testid="hot-mic-bar" data-bug-ignore="true">
      <Show when={lastRes()}>{(res) => (
        <div class="imsg-hotmic-receipt">
          <div class="imsg-hotmic-reply">
            <span>{res().spokenReply}</span>
            <button type="button" class="imsg-hotmic-x" aria-label="Dismiss reply" onClick={() => setLastRes(null)}>×</button>
          </div>
          <div class="imsg-hotmic-pills">
            <For each={res().executed}>{(act) => (
              <span class="imsg-hotmic-pill">✓ {act.label}</span>
            )}</For>
            <Show when={res().undoIds.length > 0}>
              <button
                type="button"
                class="imsg-hotmic-undo"
                onClick={async () => {
                  const ids = res().undoIds
                  setLastRes(null)
                  await props.onUndoIds(ids)
                }}
              >Undo</button>
            </Show>
          </div>
        </div>
      )}</Show>

      <Show when={voice.recording()}>
        <div class="imsg-meter" aria-hidden="true">
          <div class="imsg-meter-fill" style={{ width: `${Math.max(10, Math.round(voice.audioLevel() * 100))}%` }} />
        </div>
      </Show>

      <Show when={status()}>
        <div class="imsg-hotmic-status">{status()}</div>
      </Show>

      <form class="imsg-hotmic-bar" onSubmit={handleSubmit}>
        <button
          type="button"
          class={`imsg-hotmic-btn ${voice.recording() ? 'live' : ''}`}
          disabled={busy() && !voice.recording()}
          onClick={handleMicTap}
          aria-label={voice.recording() ? 'Stop and run voice command' : 'Start hot mic'}
        >
          <span class="imsg-hotmic-dot" aria-hidden="true" />
          {voice.recording() ? `Done · ${voice.recSec()}s` : '🎙 Talk'}
        </button>

        <input
          class="imsg-hotmic-input"
          placeholder={voice.recording() ? 'Listening… say anything, tap Done' : 'Say anything (“archive Meta, snooze these”)…'}
          value={text()}
          onInput={e => setText(e.currentTarget.value)}
        />

        <button
          type="button"
          class={`imsg-hotmic-mute ${visionOn() ? 'vision-on' : ''}`}
          title={visionOn() ? 'Screen vision ON (sees what you are looking at)' : 'Screen vision OFF'}
          aria-label="Toggle screen vision"
          onClick={() => setVisionOn(v => !v)}
        >
          👁
        </button>

        <button
          type="button"
          class="imsg-hotmic-mute"
          title={speakBack() ? 'Voice replies on' : 'Voice replies muted'}
          aria-label="Toggle spoken replies"
          onClick={() => setSpeakBack(v => !v)}
        >
          {speakBack() ? '🔊' : '🔇'}
        </button>

        <Show when={text().trim().length > 0}>
          <button type="submit" class="imsg-send" disabled={busy()} aria-label="Run command">↑</button>
        </Show>
      </form>
    </div>
  )
}
