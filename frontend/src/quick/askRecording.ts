import { createSignal, onCleanup } from 'solid-js'
import { transcribeAudio } from '../api'

// Recording is a separate, explicit fallback. Never start a second mic
// after a speech recognition error or add an Ask clip to the chat outbox.
export function askRecording(done:(value:string)=>void, warn:(msg:string)=>void) {
  const [phase,setPhase]=createSignal<'idle'|'opening'|'listening'|'reading'>('idle')
  let pending:AbortController|undefined
  let recorder:MediaRecorder|undefined
  let timer:ReturnType<typeof setTimeout>|undefined

  function cancel() {
    pending?.abort()
    pending=undefined
    clearTimeout(timer)
    const old=recorder
    recorder=undefined
    if (old) {
      if (old.state!=='inactive') old.stop()
      old.stream.getTracks().forEach(t=>t.stop())
    }
    setPhase('idle')
  }
  function finish() {
    if (recorder?.state!=='recording') return
    clearTimeout(timer)
    setPhase('reading')
    recorder.stop()
    recorder.stream.getTracks().forEach(t=>t.stop())
  }
  async function listen() {
    if (phase()!=='idle') return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==='undefined') {
      warn('Recording is unavailable. Try your keyboard mic.')
      return
    }
    setPhase('opening')
    const ac=pending=new AbortController()
    let stream:MediaStream|undefined
    try {
      stream=await navigator.mediaDevices.getUserMedia({audio:true})
      if (ac.signal.aborted) { stream.getTracks().forEach(t=>t.stop()); return }
      const mic=recorder=new MediaRecorder(stream)
      const parts:Blob[]=[]
      mic.ondataavailable=e=>{if(e.data.size)parts.push(e.data)}
      mic.onerror=()=>{
        if (ac.signal.aborted) return
        cancel()
        warn('Recording interrupted. Try your keyboard mic.')
      }
      mic.onstop=async()=>{
        if (ac.signal.aborted) return
        clearTimeout(timer)
        mic.stream.getTracks().forEach(t=>t.stop())
        setPhase('reading')
        try {
          const clip=new Blob(parts,{type:mic.mimeType || parts[0]?.type})
          const text=clip.size ? await transcribeAudio(clip,undefined,ac.signal) : ''
          if (ac.signal.aborted) return
          if (text) done(text)
          else warn('No speech detected. Tap the mic to try again.')
        } catch {
          if (!ac.signal.aborted) warn('Couldn’t transcribe that recording. Try your keyboard mic.')
        } finally { if (ac===pending) cancel() }
      }
      mic.start()
      setPhase('listening')
      timer=setTimeout(finish,25_000)
    } catch {
      stream?.getTracks().forEach(t=>t.stop())
      if (ac.signal.aborted) return
      cancel()
      warn('Allow microphone access or use your keyboard mic.')
    }
  }
  onCleanup(cancel)
  return {phase,cancel,listen,finish}
}
