import { createEffect, createSignal } from 'solid-js'
import { createSpinGestureDetector, motionEventToSpinSample } from './spinGesture'
import { motionController } from './motionPermission'
import type { MotionChartPoint, SpinUiState, TossCalibrationStats } from '../components/VoiceMotionBar'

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
  const [recording, setRecording] = createSignal(false)
  const [recSec, setRecSec] = createSignal(0)
  const [audioLevel, setAudioLevel] = createSignal(0)
  const [spinState, setSpinState] = createSignal<SpinUiState>('off')
  const [motionPeakDps, setMotionPeakDps] = createSignal(0)
  const [motionDegrees, setMotionDegrees] = createSignal(0)
  const [motionSeries, setMotionSeries] = createSignal<MotionChartPoint[]>([])
  const [tossCal, setTossCal] = createSignal(false)
  const [calStats, setCalStats] = createSignal<TossCalibrationStats>({ maxPeakDps: 0, maxDegrees: 0, hits: 0 })
  const [mocap, setMocap] = createSignal(motionController.getSnapshot())

  let recorder: MediaRecorder | null = null
  let generation = 0
  let opening = false
  let disposed = false
  let recTimer: ReturnType<typeof setInterval> | undefined
  let sendAfterStop = false
  let audioCtx: AudioContext | null = null
  let levelRaf = 0
  const spinDetector = createSpinGestureDetector()
  let motionListener: ((ev: DeviceMotionEvent) => void) | null = null
  let calHitActive = false

  const unsubMotion = motionController.subscribe(setMocap)

  function detachMotion(nextState: SpinUiState = 'off') {
    if (motionListener) { window.removeEventListener('devicemotion', motionListener); motionListener = null }
    spinDetector.reset()
    calHitActive = false
    setSpinState(nextState)
    setMotionSeries([])
    setMotionPeakDps(0)
    setMotionDegrees(0)
  }

  function attachMotion() {
    if (motionListener) return
    spinDetector.reset()
    calHitActive = false
    setSpinState('calibrating')
    motionListener = (ev: DeviceMotionEvent) => {
      const calibratingToss = tossCal()
      const res = spinDetector.sample(motionEventToSpinSample(ev, performance.now()), { commitTrigger: !calibratingToss })
      setMotionPeakDps(res.peakDps)
      setMotionDegrees(res.integratedDegrees)
      setMotionSeries(prev => [...prev.slice(-39), { peakDps: res.peakDps, degrees: res.integratedDegrees }])
      if (res.status === 'armed' && spinState() !== 'armed') setSpinState('armed')
      if (calibratingToss) {
        if (res.triggered && !calHitActive) {
          calHitActive = true
          setCalStats(s => ({ maxPeakDps: Math.max(s.maxPeakDps, res.peakDps), maxDegrees: Math.max(s.maxDegrees, res.integratedDegrees), hits: s.hits + 1 }))
        } else {
          if (!res.triggered) calHitActive = false
          setCalStats(s => ({ ...s, maxPeakDps: Math.max(s.maxPeakDps, res.peakDps), maxDegrees: Math.max(s.maxDegrees, res.integratedDegrees) }))
        }
      } else if (res.triggered && recording() && !sendAfterStop) {
        stop(true)
      }
    }
    window.addEventListener('devicemotion', motionListener, { passive: true })
  }

  createEffect(() => {
    const isRec = recording()
    const snap = mocap()
    if (opts.dictation || !isRec) { detachMotion('off'); return }
    if (!snap.supported) { detachMotion('unsupported'); return }
    if (!snap.enabled) { detachMotion('off'); return }
    if (snap.permission === 'unknown') { detachMotion('needs-permission'); return }
    if (snap.permission === 'denied') { detachMotion('denied'); return }
    attachMotion()
  })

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
    detachMotion('off')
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
        detachMotion('off')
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

  function toggleCalibration() {
    setTossCal(v => !v)
    setCalStats({ maxPeakDps: 0, maxDegrees: 0, hits: 0 })
    spinDetector.reset()
  }

  function cleanup() {
    unsubMotion()
    disposed = true
    stop()
    clearInterval(recTimer)
    detachMotion('off')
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
    recording, recSec, audioLevel, spinState, motionPeakDps, motionDegrees, motionSeries,
    tossCal, calStats, toggleMic, stopAndSend: () => stop(true), leave: () => stop(), discard, toggleCalibration, cleanup,
  }
}
