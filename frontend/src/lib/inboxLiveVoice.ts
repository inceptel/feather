// Hot-swappable realtime voice transport client for Feather Inbox.
// Supports Codex Live (WebRTC, default) and OpenAI Realtime (WebRTC) today,
// with a uniform transport seam for Gemini Live / OpenRouter Realtime WebSocket adapters.
import { startInboxVoiceSession, type InboxVoiceResult } from '../api'

export type LiveVoicePhase = 'idle' | 'connecting' | 'live' | 'listening' | 'working' | 'speaking' | 'error'

export interface LiveVoiceDelegatePayload {
  text: string
  heard: string
  itemId: string
}

export interface LiveVoiceCallbacks {
  onPhase: (phase: LiveVoicePhase, detail?: string) => void
  onLevel: (level: number) => void
  onTranscript: (role: 'user' | 'assistant', text: string, final: boolean) => void
  onDelegate: (payload: LiveVoiceDelegatePayload) => Promise<InboxVoiceResult>
  onError: (msg: string) => void
}

function chunkUtf8(text: string, maxBytes = 480): string[] {
  const enc = new TextEncoder()
  const out: string[] = []
  let cur = ''
  let bytes = 0
  for (const ch of text) {
    const b = enc.encode(ch).length
    if (bytes + b > maxBytes && cur) {
      out.push(cur)
      cur = ''
      bytes = 0
    }
    cur += ch
    bytes += b
  }
  if (cur) out.push(cur)
  return out
}

export function createInboxLiveVoiceClient(cb: LiveVoiceCallbacks) {
  let pc: RTCPeerConnection | null = null
  let dc: RTCDataChannel | null = null
  let sender: RTCRtpSender | null = null
  let micStream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let audioEl: HTMLAudioElement | null = null
  let levelTimer: ReturnType<typeof setInterval> | null = null
  let wakeLock: { release: () => Promise<void> } | null = null
  let activeTransport = ''
  let muted = false
  let speakerOff = false
  let lastHeard = ''
  const turns = new Map<string, { role: 'user' | 'assistant'; text: string }>()

  function sendEvent(ev: Record<string, any>) {
    if (dc?.readyState === 'open') {
      try { dc.send(JSON.stringify(ev)) } catch { /* channel closed mid-send */ }
    }
  }

  function sendLiveAnswer(itemId: string, text: string, channel: 'speakable' | 'commentary') {
    for (const part of chunkUtf8(text)) {
      sendEvent({
        type: 'delegation.context.append',
        delegation_item_id: itemId,
        channel,
        content: [{ type: 'input_text', text: part }],
      })
    }
  }

  function pushContext(text: string, channel: 'commentary' | 'speakable' = 'commentary') {
    if (!dc || dc.readyState !== 'open' || !text.trim()) return
    if (activeTransport === 'webrtc-codex-live') {
      for (const part of chunkUtf8(text.trim())) {
        sendEvent({
          type: 'session.context.append',
          channel,
          content: [{ type: 'input_text', text: part }],
        })
      }
    } else if (activeTransport === 'webrtc-openai-realtime') {
      sendEvent({
        type: 'conversation.item.create',
        item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: text.trim() }] },
      })
    }
  }

  async function handleCodexDelegation(item: any) {
    if (item?.target && item.target !== 'client') return
    const text = (item?.content || []).map((c: any) => c.text || '').join(' ').trim()
    const heard = turns.get(item?.user_bidi_turn_id)?.text?.trim() || lastHeard || text
    if (!text && !heard) return
    cb.onPhase('working')
    try {
      const res = await cb.onDelegate({ text: text || heard, heard, itemId: String(item.id || '') })
      if (res.decision === 'hold') {
        sendLiveAnswer(item.id, `User is still finishing their thought (holding ${res.heldChunks?.length || 1} chunk). Stay completely silent and wait for their next words.`, 'commentary')
        cb.onPhase('live')
      } else if (res.decision === 'discard') {
        sendLiveAnswer(item.id, 'Ignored or cancelled by user. Stay completely silent.', 'commentary')
        cb.onPhase('live')
      } else {
        sendLiveAnswer(item.id, res.spokenReply || 'Done.', 'speakable')
      }
    } catch (err: any) {
      sendLiveAnswer(item.id, `Failed: ${err?.message || 'Inbox backend error'}.`, 'speakable')
      cb.onPhase('live')
    }
  }

  function onCodexEvent(ev: any) {
    switch (ev.type) {
      case 'session.started':
        cb.onPhase('live')
        break
      case 'turn.created': {
        const role = ev.turn?.role === 'user' ? 'user' : 'assistant'
        turns.set(ev.turn.id, { role, text: ev.turn.transcript || '' })
        cb.onPhase(role === 'user' ? 'listening' : 'speaking')
        if (ev.turn.transcript) cb.onTranscript(role, ev.turn.transcript, false)
        break
      }
      case 'turn.delta': {
        const t = turns.get(ev.turn_id)
        if (!t) break
        t.text += ev.delta || ''
        cb.onTranscript(t.role, t.text.trim(), false)
        break
      }
      case 'turn.done': {
        const role = ev.turn?.role === 'user' ? 'user' : 'assistant'
        const prev = turns.get(ev.turn?.id)
        const finalText = String(ev.turn?.transcript ?? prev?.text ?? '').trim()
        if (ev.turn?.id) turns.set(ev.turn.id, { role, text: finalText })
        if (finalText) {
          if (role === 'user') lastHeard = finalText
          cb.onTranscript(role, finalText, true)
        }
        cb.onPhase('live')
        break
      }
      case 'delegation.created':
        void handleCodexDelegation(ev.item)
        break
      case 'error':
        cb.onError(ev.error?.message || 'Codex live voice error')
        break
    }
  }

  async function handleRealtimeFunctions(output: any[]) {
    const calls = (output || []).filter(o => o.type === 'function_call')
    if (!calls.length) return
    let shouldSpeak = false
    for (const c of calls) {
      let args: any = {}
      try { args = JSON.parse(c.arguments || '{}') } catch { /* ignore */ }
      const reqText = String(args.request || lastHeard || '').trim()
      cb.onPhase('working')
      let res: InboxVoiceResult
      try {
        res = await cb.onDelegate({ text: reqText, heard: lastHeard || reqText, itemId: String(c.call_id || '') })
      } catch (err: any) {
        res = { ok: false, decision: 'execute', transcript: reqText, spokenReply: err?.message || 'Failed.', executed: [], undoIds: [], openCardId: null }
      }
      const out = res.decision === 'hold'
        ? { status: 'held', stay_silent: true, note: 'User is still speaking; wait silently for next chunk.' }
        : res.decision === 'discard'
          ? { status: 'discarded', stay_silent: true }
          : { status: 'done', say: res.spokenReply, executed: res.executed }
      if (res.decision !== 'hold' && res.decision !== 'discard') shouldSpeak = true
      sendEvent({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(out) },
      })
    }
    if (shouldSpeak) sendEvent({ type: 'response.create' })
    else cb.onPhase('live')
  }

  function onRealtimeEvent(ev: any) {
    switch (ev.type) {
      case 'session.created': cb.onPhase('live'); break
      case 'input_audio_buffer.speech_started': cb.onPhase('listening'); break
      case 'input_audio_buffer.speech_stopped': cb.onPhase('working'); break
      case 'conversation.item.input_audio_transcription.completed': {
        const t = String(ev.transcript || '').trim()
        if (t) { lastHeard = t; cb.onTranscript('user', t, true) }
        break
      }
      case 'response.output_audio_transcript.delta':
        cb.onPhase('speaking')
        break
      case 'response.output_audio_transcript.done': {
        const t = String(ev.transcript || '').trim()
        if (t) cb.onTranscript('assistant', t, true)
        break
      }
      case 'response.done':
        cb.onPhase('live')
        void handleRealtimeFunctions(ev.response?.output || [])
        break
      case 'error':
        cb.onError(ev.error?.message || 'Realtime voice error')
        break
    }
  }

  function attachMeter(stream: MediaStream) {
    try {
      audioCtx ||= new AudioContext()
      const an = audioCtx.createAnalyser()
      an.fftSize = 512
      audioCtx.createMediaStreamSource(stream).connect(an)
      const buf = new Uint8Array(an.fftSize)
      levelTimer = setInterval(() => {
        if (muted) { cb.onLevel(0); return }
        an.getByteTimeDomainData(buf)
        let peak = 0
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128))
        cb.onLevel(Math.min(1, peak / 48))
      }, 65)
    } catch { /* meter optional */ }
  }

  function applyMic() {
    micStream?.getAudioTracks().forEach(t => { t.enabled = !muted })
    const track = micStream?.getAudioTracks()[0]
    if (sender && track && sender.track !== track) {
      void sender.replaceTrack(track).catch(() => {})
    }
  }

  async function start(opts: { provider: string; voice?: string; contextSummary?: string }) {
    stop()
    cb.onPhase('connecting', `Connecting ${opts.provider}…`)
    try {
      audioEl = document.createElement('audio')
      audioEl.autoplay = true
      audioEl.setAttribute('playsinline', '')
      audioEl.muted = speakerOff
      audioEl.play().catch(() => {}) // iOS Safari audio unlock inside tap gesture
      try { audioCtx = new AudioContext(); void audioCtx.resume().catch(() => {}) } catch { /* optional */ }

      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (audioCtx && audioCtx.state !== 'running') {
        await Promise.race([audioCtx.resume().catch(() => {}), new Promise(r => setTimeout(r, 250))])
      }
      attachMeter(micStream)

      const peer = new RTCPeerConnection()
      pc = peer
      peer.ontrack = (e) => {
        if (!audioEl) return
        audioEl.srcObject = e.streams[0]
        audioEl.muted = speakerOff
        audioEl.play().catch(() => {})
      }
      peer.onconnectionstatechange = () => {
        if (pc !== peer) return
        if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
          cb.onError('Live voice connection dropped')
          stop()
        }
      }
      sender = peer.addTransceiver('audio', { direction: 'sendrecv' }).sender
      const channel = peer.createDataChannel('oai-events')
      dc = channel
      channel.onmessage = (e) => {
        let ev: any
        try { ev = JSON.parse(e.data) } catch { return }
        if (activeTransport === 'webrtc-codex-live') onCodexEvent(ev)
        else onRealtimeEvent(ev)
      }
      channel.onopen = () => applyMic()

      const offer = await peer.createOffer()
      await peer.setLocalDescription(offer)

      const res = await startInboxVoiceSession({
        provider: opts.provider,
        sdp: offer.sdp || '',
        voice: opts.voice,
        contextSummary: opts.contextSummary,
      })
      activeTransport = res.transport

      if (res.transport === 'webrtc-codex-live' && res.sdp) {
        await peer.setRemoteDescription({ type: 'answer', sdp: res.sdp })
      } else if (res.transport === 'webrtc-openai-realtime' && res.clientSecret) {
        const r = await fetch('https://api.openai.com/v1/realtime/calls', {
          method: 'POST',
          body: offer.sdp || '',
          headers: { Authorization: `Bearer ${res.clientSecret}`, 'Content-Type': 'application/sdp' },
        })
        if (!r.ok) throw new Error(`OpenAI Realtime call failed (${r.status})`)
        await peer.setRemoteDescription({ type: 'answer', sdp: await r.text() })
      } else {
        throw new Error(`Unsupported transport: ${res.transport}`)
      }

      applyMic()
      try { wakeLock = await (navigator as any).wakeLock?.request('screen') } catch { /* optional */ }
      cb.onPhase('live', `${res.model} live`)
      return res
    } catch (err: any) {
      stop()
      const msg = err?.message || 'Could not start live voice'
      cb.onError(msg)
      cb.onPhase('error', msg)
      throw err
    }
  }

  function stop() {
    if (levelTimer) { clearInterval(levelTimer); levelTimer = null }
    try { dc?.close() } catch { /* ignore */ }
    try { pc?.close() } catch { /* ignore */ }
    micStream?.getTracks().forEach(t => t.stop())
    try { void audioCtx?.close() } catch { /* ignore */ }
    try { void wakeLock?.release() } catch { /* ignore */ }
    if (audioEl) { audioEl.srcObject = null; audioEl = null }
    pc = dc = sender = micStream = audioCtx = wakeLock = null
    activeTransport = ''
    turns.clear()
    cb.onLevel(0)
    cb.onPhase('idle')
  }

  return {
    start,
    stop,
    pushContext,
    setMuted(next: boolean) { muted = next; applyMic() },
    setSpeakerOff(next: boolean) { speakerOff = next; if (audioEl) audioEl.muted = next },
    isLive: () => Boolean(pc),
  }
}
