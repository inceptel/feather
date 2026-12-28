import { For, Show, createSignal, onCleanup } from 'solid-js'
import {
  rerouteInboxTurn, routeInboxMessage, transcribeAudio,
  type InboxRouteResult,
} from '../api'
import { Icon } from './Icon'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'

export function InboxRouterDrawer(props: {
  open: boolean
  onClose: () => void
  onRouted: (res: InboxRouteResult) => void
  onOpenChat: (sessionId: string) => void
}) {
  const [text, setText] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [transcribing, setTranscribing] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [result, setResult] = createSignal<InboxRouteResult | null>(null)
  const [rerouteMsg, setRerouteMsg] = createSignal('')

  let inputRef: HTMLInputElement | undefined

  async function submitText(raw: string) {
    const clean = raw.trim()
    if (!clean || busy()) return
    setBusy(true)
    setStatus('')
    setRerouteMsg('')
    try {
      const res = await routeInboxMessage(clean, 'omp')
      setResult(res)
      setText('')
      props.onRouted(res)
    } catch (err: any) {
      setStatus(err?.message || 'Routing failed')
    } finally {
      setBusy(false)
    }
  }

  const voice = createVoiceRecorder({
    getSessionId: () => 'inbox-router',
    onError: (msg) => setStatus(msg),
    onCaptured: async (blob, _origin, autoSend) => {
      setTranscribing(true)
      setStatus('Transcribing voice…')
      try {
        const transcript = await transcribeAudio(blob)
        if (!transcript) { setStatus('No speech detected'); return }
        const merged = [text().trim(), transcript].filter(Boolean).join(' ')
        setStatus('')
        if (autoSend) await submitText(merged)
        else { setText(merged); inputRef?.focus() }
      } catch (err: any) {
        setStatus(err?.message || 'Transcription failed')
      } finally {
        setTranscribing(false)
      }
    },
  })

  onCleanup(() => voice.cleanup())

  async function handleSubmit(e?: Event) {
    e?.preventDefault()
    if (voice.recording()) {
      voice.stopAndSend()
      return
    }
    await submitText(text())
  }

  async function handleReroute(toSessionId: string | null, spawnNew = false) {
    const cur = result()
    if (!cur || busy()) return
    setBusy(true)
    setStatus('')
    try {
      const moved = await rerouteInboxTurn({
        fromSessionId: cur.targetSessionId,
        toSessionId,
        text: cur.text,
        spawnNew,
      })
      setResult({
        ...cur,
        mode: spawnNew ? 'new' : 'existing',
        targetSessionId: moved.toSessionId,
        targetTitle: moved.targetTitle,
        targetAgent: moved.targetAgent,
        rerouteSupported: moved.rerouteSupported,
        candidates: cur.candidates.filter(c => c.sessionId !== moved.toSessionId),
      })
      setRerouteMsg(`OMP JSON updated: moved turn to "${moved.targetTitle}".`)
    } catch (err: any) {
      setStatus(err?.message || 'Reroute failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Show when={props.open}>
      <div class="imsg-router-drawer">
        <div class="imsg-router-top">
          <strong>New Message · Instant Router</strong>
          <button type="button" class="imsg-icon-sm" aria-label="Close router" onClick={props.onClose}><Icon name="close" size={16}/></button>
        </div>

        <form class="imsg-router-form" onSubmit={handleSubmit}>
          <button
            type="button"
            class={`imsg-mic-btn ${voice.recording() ? 'recording' : ''}`}
            title={voice.recording() ? 'Stop recording' : 'Dictate routed message'}
            aria-label={voice.recording() ? 'Stop recording' : 'Voice dictate'}
            onClick={() => void voice.toggleMic()}
          >
            {voice.recording() ? `${voice.recSec()}s` : <Icon name="mic" size={19}/>}
          </button>
          <input
            ref={inputRef}
            class="imsg-router-input"
            placeholder={voice.recording() ? 'Listening… tap Route to send now' : 'Type or speak anything — routes or spawns OMP…'}
            value={text()}
            onInput={e => setText(e.currentTarget.value)}
          />
          <button type="submit" class="imsg-btn pri" disabled={busy() || transcribing()}>
            <Icon name="up" size={15}/>{voice.recording() ? 'Send' : busy() ? 'Routing…' : 'Route'}
          </button>
        </form>

        <Show when={voice.recording()}>
          <div class="imsg-meter" aria-hidden="true">
            <div class="imsg-meter-fill" style={{ width: `${Math.max(8, Math.round(voice.audioLevel() * 100))}%` }} />
          </div>
        </Show>

        <Show when={status()}>
          <div class="imsg-router-status">{status()}</div>
        </Show>

        <Show when={result()}>{(res) => (
          <div class="imsg-router-card">
            <div class="imsg-router-res-head">
              <span class="imsg-tag vis">
                {res().mode === 'new' ? 'New OMP chat' : `Routed (${res().confidence}%)`}
              </span>
              <strong>{res().targetTitle}</strong>
              <button
                type="button"
                class="imsg-chip-btn"
                onClick={() => props.onOpenChat(res().targetSessionId)}
              >Open<Icon name="open" size={14}/></button>
            </div>
            <Show when={rerouteMsg()}>
              <div class="imsg-router-ok"><Icon name="check" size={14}/>{rerouteMsg()}</div>
            </Show>
            <Show when={res().rerouteSupported} fallback={
              <div class="imsg-router-note">
                Routed to {res().targetAgent}. JSON-edit reroute is OMP-only.
              </div>
            }>
              <div class="imsg-router-reroute">
                <span>Wrong chat? OMP JSON reroute:</span>
                <For each={res().candidates}>{(cand) => (
                  <button
                    type="button"
                    class="imsg-chip-btn"
                    disabled={busy()}
                    onClick={() => void handleReroute(cand.sessionId, false)}
                  >
                    <Icon name="swap" size={14}/>{cand.title.slice(0, 24)}
                  </button>
                )}</For>
                <Show when={res().mode === 'existing'}>
                  <button
                    type="button"
                    class="imsg-chip-btn"
                    disabled={busy()}
                    onClick={() => void handleReroute(null, true)}
                  ><Icon name="plus" size={14}/>New OMP chat</button>
                </Show>
              </div>
            </Show>
          </div>
        )}</Show>
      </div>
    </Show>
  )
}
