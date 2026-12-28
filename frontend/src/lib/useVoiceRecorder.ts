import { createSignal } from 'solid-js'
import { useCapabilities } from './capabilities'

const AUDIO_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']

function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  return AUDIO_MIMES.find(m => MediaRecorder.isTypeSupported(m)) || ''
}

export function createVoiceRecorder(opts: {
  getSessionId: () => string
  beforeSend?: () => void
  onCaptured: (blob: Blob, originSessionId: string, autoSend: boolean) => Promise<void>
  onError: (msg: string) => void
  dictation?: boolean
}) {
  const features = useCapabilities()
  const available = () => features()?.transcription === true && typeof MediaRecorder !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  const [recording, setRecording] = createSignal(false)
  const [recSec, setRecSec] = createSignal(0)
  const [audioLevel, setAudioLevel] = createSignal(0)

  let recorder: MediaRecorder | null = null
  let generation = 0
  let opening = false
  let disposed = false
  let recTimer: ReturnType<typeof setInterval> | undefined
  let sendAfterStop = false
  let audioCtx: AudioContext | null = null
  let levelRaf = 0

  function stopAudioMeter() {
    if (levelRaf) { cancelAnimationFrame(levelRaf); levelRaf = 0 }
    if (audioCtx) { void audioCtx.close().catch(() => {}); audioCtx = null }
    setAudioLevel(0)
  }

  function stop(send = false) {
    generation++
    opening = false
    if (!recorder || recorder.state === 'inactive') return
    if (send) opts.beforeSend?.()
    sendAfterStop = send
    stopAudioMeter()
    setRecording(false)
    clearInterval(recTimer)
    // A recorder can finish synchronously, clearing the active take in onstop.
    const current = recorder
    try { current.stop() } catch (e) { console.warn('[voice] stop',e) }
    if (recorder === current) current.stream.getTracks().forEach(track => track.stop())
  }

  function prepareMeter() {
    if (audioCtx) return
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) return
      audioCtx = new Ctx()
      if (audioCtx?.state === 'suspended') void audioCtx.resume().catch(e=>console.warn('[voice] meter unavailable',e))
    } catch { /* a meter is optional */ }
  }
  function startAudioMeter(stream: MediaStream) {
    prepareMeter()
    if (!audioCtx) return
    try {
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

  async function toggleMic() {
    if (recording()) { stop(); return }
    if (disposed || opening || recorder) return
    const origin = opts.getSessionId()
    const turn = ++generation
    opening = true
    let stream: MediaStream | undefined
    try {
      if (opts.dictation) prepareMeter() // still in the microphone button gesture
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      if (disposed || turn !== generation || origin !== opts.getSessionId()) {
        stream.getTracks().forEach(t => t.stop())
        return
      }
      const chunks: Blob[] = []
      sendAfterStop = false
      const mimeType = pickAudioMime()
      const current = recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      current.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      current.onerror = () => {
        if (current !== recorder) return
        stop()
        if (opts.dictation) {
          recorder = null
          // A device can disappear after the browser has already set the
          // recorder to inactive. Discard its partial, unapproved capture.
          current.stream.getTracks().forEach(track=>track.stop())
          stopAudioMeter()
          setRecording(false)
          clearInterval(recTimer)
          opts.onError('Recording stopped unexpectedly.')
        }
      }
      current.onstop = async () => {
        current.stream.getTracks().forEach(t => t.stop())
        if (recorder !== current) return
        recorder = null
        stopAudioMeter()
        setRecording(false)
        clearInterval(recTimer)
        const autoSend = sendAfterStop
        sendAfterStop = false
        const blob = new Blob(chunks, { type: current.mimeType || mimeType || 'audio/webm' })
        if (blob.size) await opts.onCaptured(blob, origin, autoSend)
        else opts.onError('The recording was empty.')
      }
      current.start(1000)
      setRecSec(0)
      const started = Date.now()
      recTimer = setInterval(() => setRecSec(Math.floor((Date.now() - started) / 1000)), 250)
      setRecording(true)
      startAudioMeter(stream)
    } catch (err: any) {
      stream?.getTracks().forEach(track => track.stop())
      if (turn === generation) { stopAudioMeter(); recorder = null; opts.onError(err?.message || 'Mic unavailable') }
    } finally { if (turn === generation) opening = false }
  }

  function cleanup() {
    disposed = true
    stop()
    clearInterval(recTimer)
    stopAudioMeter()
  }

  function discard() {
    stop()
    // A canceled take must not block a new one until its asynchronous
    // stop event. The old callback checks the recorder identity.
    recorder = null
    stopAudioMeter()
  }

  return {
    available, recording, recSec, audioLevel, toggleMic, stopAndSend: () => stop(true), leave: () => stop(), discard, cleanup,
  }
}
