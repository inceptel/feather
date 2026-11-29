import { createSignal } from 'solid-js'
import { createSpinGestureDetector, motionEventToSpinSample } from './spinGesture'
import type { MotionChartPoint, TossCalibrationStats } from '../components/VoiceMotionBar'

const AUDIO_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']

function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  return AUDIO_MIMES.find(m => MediaRecorder.isTypeSupported(m)) || ''
}

export function createVoiceRecorder(opts: {
  getSessionId: () => string
  onCaptured: (blob: Blob, originSessionId: string, autoSend: boolean) => Promise<void>
  onError: (msg: string) => void
}) {
  const [recording, setRecording] = createSignal(false)
  const [recSec, setRecSec] = createSignal(0)
  const [audioLevel, setAudioLevel] = createSignal(0)
  const [spinState, setSpinState] = createSignal<'off' | 'calibrating' | 'armed' | 'denied' | 'unsupported'>('off')
  const [motionPeakDps, setMotionPeakDps] = createSignal(0)
  const [motionDegrees, setMotionDegrees] = createSignal(0)
  const [motionSeries, setMotionSeries] = createSignal<MotionChartPoint[]>([])
  const [tossCal, setTossCal] = createSignal(false)
  const [calStats, setCalStats] = createSignal<TossCalibrationStats>({ maxPeakDps: 0, maxDegrees: 0, hits: 0 })

  let recorder: MediaRecorder | null = null
  let recChunks: Blob[] = []
  let recTimer: ReturnType<typeof setInterval> | undefined
  let recOriginSessionId = ''
  let sendAfterStop = false
  let audioCtx: AudioContext | null = null
  let levelRaf = 0
  const spinDetector = createSpinGestureDetector()
  let motionListener: ((ev: DeviceMotionEvent) => void) | null = null
  let calHitActive = false

  function stopMotion() {
    if (motionListener) { window.removeEventListener('devicemotion', motionListener); motionListener = null }
    spinDetector.reset()
    calHitActive = false
    setSpinState('off')
    setMotionSeries([])
    setMotionPeakDps(0)
    setMotionDegrees(0)
  }

  function stopAudioMeter() {
    if (levelRaf) { cancelAnimationFrame(levelRaf); levelRaf = 0 }
    if (audioCtx) { void audioCtx.close().catch(() => {}); audioCtx = null }
    setAudioLevel(0)
  }

  function stopAndSend() {
    sendAfterStop = true
    stopMotion()
    stopAudioMeter()
    setRecording(false)
    clearInterval(recTimer)
    try { recorder?.stop() } catch {}
  }

  async function startMotion() {
    if (!window.isSecureContext || !('DeviceMotionEvent' in window)) { setSpinState('unsupported'); return }
    const Ctor = window.DeviceMotionEvent as typeof DeviceMotionEvent & { requestPermission?: () => Promise<PermissionState> }
    if (typeof Ctor.requestPermission === 'function') {
      try {
        const perm = await Ctor.requestPermission()
        if (perm !== 'granted') { setSpinState('denied'); return }
      } catch { setSpinState('denied'); return }
    }
    spinDetector.reset()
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
        stopAndSend()
      }
    }
    window.addEventListener('devicemotion', motionListener)
  }

  function startAudioMeter(stream: MediaStream) {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) return
      audioCtx = new Ctx()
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
    if (recording()) {
      sendAfterStop = false
      stopMotion()
      stopAudioMeter()
      setRecording(false)
      clearInterval(recTimer)
      try { recorder?.stop() } catch {}
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      recOriginSessionId = opts.getSessionId()
      recChunks = []
      sendAfterStop = false
      const mimeType = pickAudioMime()
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data) }
      recorder.onerror = () => { try { recorder?.stop() } catch {} }
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop())
        stopMotion()
        stopAudioMeter()
        const autoSend = sendAfterStop
        sendAfterStop = false
        const blob = new Blob(recChunks, { type: recorder?.mimeType || mimeType || 'audio/webm' })
        if (blob.size) await opts.onCaptured(blob, recOriginSessionId, autoSend)
      }
      recorder.start(1000)
      setRecSec(0)
      const started = Date.now()
      recTimer = setInterval(() => setRecSec(Math.floor((Date.now() - started) / 1000)), 250)
      setRecording(true)
      startAudioMeter(stream)
      void startMotion()
    } catch (err: any) {
      opts.onError(err?.message || 'Mic unavailable')
    }
  }

  function toggleCalibration() {
    setTossCal(v => !v)
    setCalStats({ maxPeakDps: 0, maxDegrees: 0, hits: 0 })
    spinDetector.reset()
  }

  function cleanup() {
    clearInterval(recTimer)
    stopMotion()
    stopAudioMeter()
  }

  return {
    recording, recSec, audioLevel, spinState, motionPeakDps, motionDegrees, motionSeries,
    tossCal, calStats, toggleMic, stopAndSend, toggleCalibration, cleanup,
  }
}
