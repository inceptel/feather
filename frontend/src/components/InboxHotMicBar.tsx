import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import {
  clearInboxVoiceBuffer, fetchInboxVoiceProviders, sendInboxVoiceCommand,
  type InboxVoiceProviderInfo, type InboxVoiceResult,
} from '../api'
import { resizeImage } from '../lib/attachments'
import { captureScreenBlob } from '../lib/bugCapture'
import { createInboxLiveVoiceClient, type LiveVoicePhase } from '../lib/inboxLiveVoice'

const PROVIDER_STORAGE_KEY = 'feather.inboxVoice.provider'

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
  selectedCardTitle: string
  activeTabLabel: string
  getVisibleCardIds: () => string[]
  onExecuted: (res: InboxVoiceResult) => Promise<void>
  onUndoIds: (ids: string[]) => Promise<void>
}) {
  const voiceSessionId = `inbox-live-${Math.random().toString(36).slice(2, 10)}`
  const [text, setText] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [phase, setPhase] = createSignal<LiveVoicePhase>('idle')
  const [status, setStatus] = createSignal('')
  const [liveTicker, setLiveTicker] = createSignal('')
  const [heldChunks, setHeldChunks] = createSignal<string[]>([])
  const [level, setLevel] = createSignal(0)
  const [muted, setMuted] = createSignal(false)
  const [speakBack, setSpeakBack] = createSignal(true)
  const [visionOn, setVisionOn] = createSignal(true)
  const [providers, setProviders] = createSignal<InboxVoiceProviderInfo[]>([])
  const [providerId, setProviderId] = createSignal<string>('codex-live')
  const [lastRes, setLastRes] = createSignal<InboxVoiceResult | null>(null)

  const isLive = () => phase() !== 'idle' && phase() !== 'error'

  function currentContextSummary() {
    const tab = props.activeTabLabel || 'All'
    const open = props.selectedCardTitle ? `Open thread: "${props.selectedCardTitle}".` : 'No thread open.'
    return `Viewing tab "${tab}". ${open}`
  }

  async function executeBrainCommand(opts: { text?: string; allowHold: boolean; forceFlush?: boolean }) {
    const visibleCardIds = props.getVisibleCardIds()
    const screenImage = visionOn() ? await captureCompactScreenDataUrl() : null
    const res = await sendInboxVoiceCommand({
      text: opts.text,
      sessionId: voiceSessionId,
      allowHold: opts.allowHold,
      forceFlush: opts.forceFlush,
      selectedCardId: props.selectedCardId,
      activeTab: props.activeTabLabel,
      visibleCardIds,
      screenImage,
    })
    if (res.decision === 'hold') {
      setHeldChunks(res.heldChunks || [])
      setStatus(res.holdReason || 'Holding chunk — keep talking…')
    } else if (res.decision === 'discard') {
      setHeldChunks([])
      setStatus('')
    } else {
      setHeldChunks([])
      setLastRes(res)
      setStatus('')
      await props.onExecuted(res)
    }
    return res
  }

  const live = createInboxLiveVoiceClient({
    onPhase: (p, detail) => {
      setPhase(p)
      if (detail && (p === 'connecting' || p === 'error')) setStatus(detail)
      else if (p === 'live') setStatus('')
    },
    onLevel: (lvl) => setLevel(lvl),
    onTranscript: (role, txt, final) => {
      if (!txt) return
      setLiveTicker(`${role === 'user' ? 'You' : 'Codex'}: ${txt.slice(-110)}`)
      if (final && role === 'assistant') setStatus('')
    },
    onDelegate: async ({ text: handoff, heard }) => {
      setBusy(true)
      try {
        return await executeBrainCommand({ text: handoff || heard, allowHold: true })
      } finally {
        setBusy(false)
      }
    },
    onError: (msg) => setStatus(msg),
  })

  onMount(async () => {
    try {
      const data = await fetchInboxVoiceProviders()
      setProviders(data.providers || [])
      let saved = ''
      try { saved = localStorage.getItem(PROVIDER_STORAGE_KEY) || '' } catch { /* ignore */ }
      const match = (data.providers || []).find(p => p.id === saved && p.ready)
      setProviderId(match?.id || data.defaultProvider || 'codex-live')
    } catch { /* keep default codex-live */ }
  })

  // Push live screen context silently to Codex whenever tab or open card changes during a live call
  createEffect(() => {
    const summary = currentContextSummary()
    if (isLive()) live.pushContext(`Screen updated: ${summary}`, 'commentary')
  })

  onCleanup(() => {
    live.stop()
    void clearInboxVoiceBuffer(voiceSessionId).catch(() => {})
  })

  async function toggleLiveCall() {
    if (isLive()) {
      live.stop()
      setMuted(false)
      setLiveTicker('')
      setStatus('')
      return
    }
    setStatus('')
    setLiveTicker('')
    live.setMuted(false)
    live.setSpeakerOff(!speakBack())
    try {
      await live.start({ provider: providerId(), contextSummary: currentContextSummary() })
    } catch { /* status already set by onError */ }
  }

  async function handleProviderChange(nextId: string) {
    setProviderId(nextId)
    try { localStorage.setItem(PROVIDER_STORAGE_KEY, nextId) } catch { /* ignore */ }
    if (isLive()) {
      live.stop()
      try {
        await live.start({ provider: nextId, contextSummary: currentContextSummary() })
      } catch { /* status already set */ }
    }
  }

  function toggleMuteMic() {
    const next = !muted()
    setMuted(next)
    live.setMuted(next)
  }

  function toggleSpeaker() {
    const next = !speakBack()
    setSpeakBack(next)
    live.setSpeakerOff(!next)
  }

  async function flushHeldChunks() {
    if (!heldChunks().length || busy()) return
    setBusy(true)
    setStatus('Sending held chunks…')
    try {
      const res = await executeBrainCommand({ allowHold: false, forceFlush: true })
      if (isLive() && res.spokenReply) live.pushContext(`Completed held request: ${res.spokenReply}`, 'speakable')
    } catch (err: any) {
      setStatus(err?.message || 'Flush failed')
    } finally {
      setBusy(false)
    }
  }

  async function clearHeld() {
    setHeldChunks([])
    setStatus('')
    await clearInboxVoiceBuffer(voiceSessionId).catch(() => {})
  }

  async function handleTypedSubmit(e: Event) {
    e.preventDefault()
    const clean = text().trim()
    if (!clean || busy()) return
    setBusy(true)
    setStatus(visionOn() ? 'Snapping screen & running tools…' : 'Running tools…')
    try {
      const res = await executeBrainCommand({ text: clean, allowHold: false })
      setText('')
      if (isLive() && res.spokenReply) live.pushContext(`Typed command done: ${res.spokenReply}`, 'speakable')
    } catch (err: any) {
      setStatus(err?.message || 'Command failed')
    } finally {
      setBusy(false)
    }
  }

  const phaseLabel = () => {
    switch (phase()) {
      case 'connecting': return 'Connecting…'
      case 'listening': return 'Listening'
      case 'working': return 'Acting…'
      case 'speaking': return 'Speaking'
      case 'live': return muted() ? 'Muted' : 'Live'
      default: return '🎙 Live'
    }
  }

  return (
    <div class="imsg-hotmic-dock" data-testid="hot-mic-bar" data-bug-ignore="true">
      <Show when={heldChunks().length > 0}>
        <div class="imsg-hotmic-buffer" data-testid="chunk-buffer-pill">
          <div class="imsg-hotmic-buffer-txt">
            <strong>⏳ Chunk {heldChunks().length} held</strong>
            <span>“{heldChunks().join(' … ').slice(-120)}”</span>
          </div>
          <div class="imsg-hotmic-buffer-acts">
            <button type="button" class="imsg-hotmic-flush" disabled={busy()} onClick={() => void flushHeldChunks()}>Send now</button>
            <button type="button" class="imsg-hotmic-x" aria-label="Clear buffered chunks" onClick={() => void clearHeld()}>×</button>
          </div>
        </div>
      </Show>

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

      <Show when={isLive()}>
        <div class="imsg-meter" aria-hidden="true">
          <div class="imsg-meter-fill" style={{ width: `${Math.max(8, Math.round(level() * 100))}%` }} />
        </div>
      </Show>

      <Show when={liveTicker() && isLive()}>
        <div class="imsg-hotmic-ticker">{liveTicker()}</div>
      </Show>

      <Show when={status()}>
        <div class="imsg-hotmic-status">{status()}</div>
      </Show>

      <form class="imsg-hotmic-bar" onSubmit={handleTypedSubmit}>
        <button
          type="button"
          class={`imsg-hotmic-btn ${isLive() ? 'live' : ''}`}
          onClick={() => void toggleLiveCall()}
          aria-label={isLive() ? 'End live voice session' : 'Start hands-free live voice'}
          title={isLive() ? 'Tap to end hands-free live voice' : 'Tap once for hands-free streaming voice (no Send needed)'}
        >
          <span class="imsg-hotmic-dot" aria-hidden="true" />
          {phaseLabel()}
        </button>

        <Show when={isLive()}>
          <button
            type="button"
            class={`imsg-hotmic-mute ${muted() ? 'muted-on' : ''}`}
            title={muted() ? 'Unmute mic' : 'Mute mic'}
            aria-label={muted() ? 'Unmute mic' : 'Mute mic'}
            onClick={toggleMuteMic}
          >
            {muted() ? '🎙✕' : '🎙'}
          </button>
        </Show>

        <input
          class="imsg-hotmic-input"
          placeholder={isLive() ? 'Hands-free live — just talk naturally…' : 'Tap Live to talk hands-free, or type…'}
          value={text()}
          onInput={e => setText(e.currentTarget.value)}
        />

        <Show when={providers().length > 0}>
          <select
            class="imsg-hotmic-prov"
            aria-label="Voice provider"
            title="Hot-swap realtime voice model"
            value={providerId()}
            onChange={e => void handleProviderChange(e.currentTarget.value)}
          >
            <For each={providers()}>{(p) => (
              <option value={p.id} disabled={!p.ready}>
                {p.label}{p.ready ? '' : ' (swap slot)'}
              </option>
            )}</For>
          </select>
        </Show>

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
          title={speakBack() ? 'Speaker on' : 'Speaker muted'}
          aria-label="Toggle voice speaker"
          onClick={toggleSpeaker}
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
