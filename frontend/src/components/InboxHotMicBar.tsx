import { For, Show, createSignal, onCleanup } from 'solid-js'
import { sendInboxVoiceCommand, transcribeAudio, type InboxVoiceResult } from '../api'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'

export function InboxHotMicBar(props: {
  selectedCardId: string | null
  onExecuted: (res: InboxVoiceResult) => Promise<void>
  onUndoIds: (ids: string[]) => Promise<void>
}) {
  const [text, setText] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [speakBack, setSpeakBack] = createSignal(true)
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
    setStatus('Running tools…')
    try {
      const res = await sendInboxVoiceCommand(clean, props.selectedCardId)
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
    <div class="imsg-hotmic-dock" data-testid="hot-mic-bar">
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
          placeholder={voice.recording() ? 'Listening… say anything, tap Done' : 'Say or type anything (“clear Twilio, snooze HOA”)…'}
          value={text()}
          onInput={e => setText(e.currentTarget.value)}
        />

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
