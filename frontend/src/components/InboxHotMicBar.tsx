import { For, Show, createSignal, onCleanup } from 'solid-js'
import { plainLabel } from '../lib/plainLabel'
import { Icon } from './Icon'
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

function playWalkieTone(kind: 'start' | 'roger' | 'cancel', enabled: boolean) {
  if (!enabled || typeof window === 'undefined') return
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const now = ctx.currentTime
    const notes = kind === 'start'
      ? [[880, 0, 0.055]]
      : kind === 'roger'
        ? [[1046, 0, 0.05], [784, 0.065, 0.06]]
        : [[330, 0, 0.08]]
    for (const [freq, offset, dur] of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + offset)
      gain.gain.setValueAtTime(0.0001, now + offset)
      gain.gain.exponentialRampToValueAtTime(0.06, now + offset + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur)
      osc.connect(gain).connect(ctx.destination)
      osc.start(now + offset)
      osc.stop(now + offset + dur + 0.01)
    }
    setTimeout(() => { void ctx.close().catch(() => {}) }, 250)
  } catch { /* audio cues optional */ }
}

const MIN_HOLD_MS = 320
const CANCEL_SLIDE_PX = 64

export function InboxHotMicBar(props: {
  selectedCardId: string | null
  selectedCardTitle: string
  activeTabLabel: string
  getVisibleCardIds: () => string[]
  onExecuted: (res: InboxVoiceResult) => Promise<void>
  onUndoIds: (ids: string[]) => Promise<void>
}) {
  const [text, setText] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [holding, setHolding] = createSignal(false)
  const [cancelArmed, setCancelArmed] = createSignal(false)
  const [speakBack, setSpeakBack] = createSignal(true)
  const [visionOn, setVisionOn] = createSignal(false)
  const [lastRes, setLastRes] = createSignal<InboxVoiceResult | null>(null)

  let pressAt = 0
  let pressX = 0
  let pressY = 0
  let activePointerId: number | null = null
  let startingMic = false
  let discardNext = false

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
    setStatus(visionOn() ? 'Reading screen & acting…' : 'Running tools…')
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
    getSessionId: () => 'inbox-walkie',
    onError: (msg) => { setHolding(false); setCancelArmed(false); setStatus(msg) },
    onCaptured: async (blob, _originId, autoSend) => {
      if (!autoSend || discardNext) {
        discardNext = false
        return
      }
      setBusy(true)
      setStatus('Transcribing…')
      try {
        const transcript = await transcribeAudio(blob)
        if (!transcript) { setStatus('Heard silence — hold and try again'); setBusy(false); return }
        setBusy(false)
        await runCommand(transcript)
      } catch (err: any) {
        setStatus(err?.message || 'Transcription failed')
        setBusy(false)
      }
    },
  })

  onCleanup(() => voice.cleanup())

  async function onPttDown(e: PointerEvent) {
    if (busy() || holding() || startingMic) return
    e.preventDefault()
    activePointerId = e.pointerId
    pressAt = Date.now()
    pressX = e.clientX
    pressY = e.clientY
    discardNext = false
    setCancelArmed(false)
    setHolding(true)
    setStatus('')
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch { /* optional */ }
    try { navigator.vibrate?.(12) } catch { /* optional */ }
    playWalkieTone('start', speakBack())

    startingMic = true
    await voice.toggleMic()
    startingMic = false

    // User released before getUserMedia resolved -> abort cleanly without stuck recording
    if (!holding() && voice.recording()) {
      discardNext = true
      void voice.toggleMic()
    }
  }

  function onPttMove(e: PointerEvent) {
    if (!holding() || activePointerId !== e.pointerId) return
    const dx = pressX - e.clientX
    const dy = pressY - e.clientY
    setCancelArmed(dx > CANCEL_SLIDE_PX || dy > CANCEL_SLIDE_PX)
  }

  function finishPtt(forceCancel = false) {
    if (!holding()) return
    const heldMs = Date.now() - pressAt
    const shouldCancel = forceCancel || cancelArmed() || heldMs < MIN_HOLD_MS
    setHolding(false)
    setCancelArmed(false)
    activePointerId = null

    if (shouldCancel) {
      discardNext = true
      playWalkieTone('cancel', speakBack())
      if (voice.recording()) void voice.toggleMic()
      if (!forceCancel && !cancelArmed() && heldMs < MIN_HOLD_MS) {
        setStatus('Hold to talk · release to send')
      } else {
        setStatus('Cancelled')
        setTimeout(() => { if (status() === 'Cancelled') setStatus('') }, 1200)
      }
      return
    }

    discardNext = false
    playWalkieTone('roger', speakBack())
    if (voice.recording()) voice.stopAndSend()
  }

  function handleTypedSubmit(e: Event) {
    e.preventDefault()
    void runCommand(text())
  }

  return (
    <div class="imsg-hotmic-dock" data-testid="hot-mic-bar" data-bug-ignore="true">
      <Show when={lastRes()} keyed>{(res) => (
        <div class="imsg-hotmic-receipt">
          <div class="imsg-hotmic-reply">
            <span>{res.spokenReply}</span>
            <button type="button" class="imsg-hotmic-x" aria-label="Dismiss reply" onClick={() => setLastRes(null)}><Icon name="close" size={16}/></button>
          </div>
          <div class="imsg-hotmic-pills">
            <For each={res.executed}>{(act) => (
              <span class="imsg-hotmic-pill"><Icon name="check" size={13}/>{plainLabel(act.label)}</span>
            )}</For>
            <Show when={res.undoIds.length > 0}>
              <button
                type="button"
                class="imsg-hotmic-undo"
                onClick={async () => {
                  const ids = res.undoIds
                  setLastRes(null)
                  await props.onUndoIds(ids)
                }}
              >Undo</button>
            </Show>
          </div>
        </div>
      )}</Show>

      <Show when={holding() || voice.recording()}>
        <div class={`imsg-walkie-hud ${cancelArmed() ? 'cancel' : ''}`} data-testid="walkie-hud">
          <span class="imsg-walkie-tx">{cancelArmed() ? <><Icon name="close" size={14}/>Release to cancel</> : <><i class="tx-dot"/>TX {voice.recSec()}s · Slide up or left to cancel</>}</span>
          <div class="imsg-meter" aria-hidden="true">
            <div class="imsg-meter-fill" style={{ width: `${Math.max(10, Math.round(voice.audioLevel() * 100))}%` }} />
          </div>
        </div>
      </Show>

      <Show when={status() && !holding()}>
        <div class="imsg-hotmic-status">{status()}</div>
      </Show>

      <form class="imsg-hotmic-bar" onSubmit={handleTypedSubmit}>
        <button
          type="button"
          class={`imsg-hotmic-btn walkie ${holding() ? 'live' : ''} ${cancelArmed() ? 'cancel' : ''}`}
          data-testid="walkie-ptt-btn"
          disabled={busy() && !holding()}
          onPointerDown={e => void onPttDown(e)}
          onPointerMove={onPttMove}
          onPointerUp={() => finishPtt(false)}
          onPointerCancel={() => finishPtt(true)}
          onContextMenu={e => e.preventDefault()}
          aria-label="Hold to talk, release to run Inbox command"
          title="Press and hold to talk (Walkie-Talkie). Release to send; slide left/up to cancel."
        >
          <span class="imsg-hotmic-dot" aria-hidden="true" />
          {cancelArmed() ? <><Icon name="close" size={16}/>Cancel</> : holding() ? `TX · ${voice.recSec()}s` : <><Icon name="mic" size={17}/>Hold to Talk</>}
        </button>

        <input
          class="imsg-hotmic-input"
          placeholder={holding() ? 'Release to send…' : 'Or type…'}
          value={text()}
          onInput={e => setText(e.currentTarget.value)}
        />

        <button
          type="button"
          class={`imsg-hotmic-mute ${visionOn() ? 'vision-on' : ''}`}
          aria-pressed={visionOn()}
          title={visionOn() ? 'Screen vision ON (captures screen with command)' : 'Screen vision OFF'}
          aria-label="Toggle screen vision"
          onClick={() => setVisionOn(v => !v)}
        >
          <Icon name={visionOn() ? 'eye' : 'eye-off'} size={16}/>
          <span class="imsg-toggle-lbl">Vision</span>
        </button>

        <button
          type="button"
          class={`imsg-hotmic-mute ${!speakBack() ? 'muted-on' : ''}`}
          aria-pressed={speakBack()}
          title={speakBack() ? 'Walkie tones & voice replies ON' : 'Audio muted'}
          aria-label="Toggle audio feedback"
          onClick={() => setSpeakBack(v => !v)}
        >
          <Icon name={speakBack() ? 'sound' : 'muted'} size={16}/>
          <span class="imsg-toggle-lbl">Audio</span>
        </button>

        <Show when={text().trim().length > 0}>
          <button type="submit" class="imsg-send" disabled={busy()} aria-label="Run command"><Icon name="up" size={19}/></button>
        </Show>
      </form>
    </div>
  )
}
