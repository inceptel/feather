import { createSignal, onCleanup } from 'solid-js'
import { transcribeAudio } from '../api'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'
import { readPhrase } from './phrase'

type Phase = 'idle'|'opening'|'listening'|'reading'
export function quickVoice(done: (text: string, send: boolean) => void, error: (msg: string) => void) {
  const [phase,setPhase] = createSignal<Phase>('idle')
  let timer: ReturnType<typeof setInterval> | undefined
  let active: AbortController | undefined
  let closed = false
  let take = 0
  let shouldCheckGo = false

  const recorder = createVoiceRecorder({
    dictation: true,
    getSessionId: () => 'quick-'+take,
    onError: () => {
      if (closed || phase()==='idle') return
      clearInterval(timer)
      setPhase('idle')
      error('Couldn’t record. Check microphone access or type it instead.')
    },
    onCaptured: async (blob, session, tappedSend) => {
      if (session!=='quick-'+take) return
      clearInterval(timer)
      if (closed || document.hidden || phase()==='idle') return
      setPhase('reading')
      const ac = active = new AbortController()
      const timeout = setTimeout(()=>ac.abort(),20_000)
      try {
        const transcript = await transcribeAudio(blob,undefined,ac.signal)
        if (closed || document.hidden || ac.signal.aborted) return
        setPhase('idle')
        if (!transcript) { error('I didn’t catch that. Speak again or type it instead.'); return }
        done(transcript,tappedSend || (shouldCheckGo && readPhrase(transcript).go))
      } catch (e) {
        if (closed || active!==ac) return
        console.warn('[quick] speech unavailable',e)
        setPhase('idle')
        error('Couldn’t transcribe that. Try the microphone again or type it instead.')
      } finally { clearTimeout(timeout); if (active===ac) active=undefined }
    },
  })
  function finish(send = false) {
    if (!recorder.recording()) return
    clearInterval(timer)
    shouldCheckGo = !send
    setPhase('reading')
    if (send) recorder.stopAndSend()
    else recorder.leave()
  }
  async function listen() {
    if (closed || phase()!=='idle') return
    shouldCheckGo=false
    setPhase('opening')
    await recorder.toggleMic()
    if (closed || !recorder.recording() || phase()!=='opening') return
    setPhase('listening')
    // A pause ends capture. Only an explicit tap or a final spoken "go"
    // can authorize delivery. Quiet devices always have a Finish button.
    let loud = 0, lastSound = 0
    const began=performance.now()
    timer = setInterval(() => {
      const now=performance.now()
      if (recorder.audioLevel()>=0.045) { lastSound=now; loud++ }
      if ((loud>=4 && now-lastSound>1250) || now-began>25_000) finish()
    },60)
  }
  function cancel() {
    take++
    clearInterval(timer)
    active?.abort()
    active=undefined
    setPhase('idle')
    recorder.discard()
  }
  onCleanup(() => {
    closed=true
    active?.abort()
    clearInterval(timer)
    recorder.cleanup()
  })
  return { listen, phase, finish, cancel, level: recorder.audioLevel, seconds: recorder.recSec }
}
