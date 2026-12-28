import { createSignal, onCleanup } from 'solid-js'
import { askRecording } from './askRecording'

type Speech = {
  interimResults: boolean
  continuous: boolean
  lang: string
  onstart?: () => void
  onresult?: (event: { results: ArrayLike<ArrayLike<{ transcript:string }>> }) => void
  onerror?: (event:{error:string}) => void
  onend?: () => void
  start(): void
  stop(): void
  abort(): void
}
type Recognizer = new()=>Speech
type VoiceWindow = Window & { SpeechRecognition?:Recognizer; webkitSpeechRecognition?:Recognizer }

// Live dictation has no conversation, voice model or delegation step.
// Partial results replace one another. Only the form can submit a request.
export function askVoice(update:(value:string)=>void, warn:(text:string)=>void) {
  const w=window as VoiceWindow
  const Recognize=w.SpeechRecognition || w.webkitSpeechRecognition
  const [state,setState]=createSignal<'idle'|'opening'|'listening'|'finishing'>('idle')
  let active:Speech|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  let prefix=''
  let live=!!Recognize
  const fallback=askRecording(text=>update(prefix+text),warn)
  function release() {
    const old=active
    active=undefined
    clearTimeout(timer)
    setState('idle')
    return old
  }
  function cancel() {
    const old=release()
    if (old) {
      try { old.abort() } catch (e) { console.warn('[ask] microphone already closed',e) }
    }
    if (fallback.phase()!=='idle') fallback.cancel()
  }
  function finish() {
    const speech=active
    if (!speech) {
      if (fallback.phase()==='listening') fallback.finish()
      else cancel()
      return
    }
    if (state()!=='listening') { cancel(); return }
    setState('finishing')
    clearTimeout(timer)
    timer=setTimeout(cancel,1200)
    try { speech.stop() } catch (e) {
      console.warn('[ask] dictation stopped early',e)
      cancel()
    }
  }
  function start(value:string) {
    prefix=value.trimEnd()
    if (prefix) prefix+=' '
    if (!live || !Recognize) { void fallback.listen(); return }
    let heard=false
    const unavailable=()=>{
      cancel()
      live=false
      warn('Live dictation is unavailable. Tap the mic to record, or use your keyboard mic.')
    }
    try {
      const speech=active=new Recognize()
      speech.lang=navigator.language || 'en-US'
      speech.interimResults=true
      speech.continuous=true
      speech.onstart=()=>{
        if (active!==speech || state()!=='opening') return
        setState('listening')
        clearTimeout(timer)
        timer=setTimeout(finish,60_000)
      }
      speech.onresult=e=>{
        if (active!==speech || document.hidden) return
        const part=Array.from(e.results,r=>r[0]?.transcript.trim()).filter(Boolean).join(' ')
        heard=!!part
        update(prefix+part)
      }
      speech.onerror=e=>{
        if (active!==speech) return
        release()
        if (e.error==='no-speech') warn('No speech detected. Tap the mic to try again.')
        else if (e.error==='not-allowed') warn('Allow microphone access or use your keyboard mic.')
        else if (e.error!=='aborted') unavailable()
      }
      speech.onend=()=>{
        if (active!==speech) return
        release()
        if (!heard) warn('No speech detected. Tap the mic to try again.')
      }
      setState('opening')
      timer=setTimeout(unavailable,3000)
      speech.start()
    } catch (e) {
      console.warn('[ask] could not start live dictation',e)
      unavailable()
    }
  }
  onCleanup(cancel)
  const status=()=>{
    if (state()==='listening') return 'Listening'
    if (state()==='finishing') return 'Finishing dictation'
    if (fallback.phase()==='reading') return 'Transcribing'
    if (fallback.phase()==='listening') return 'Recording · tap stop when done'
    if (state()==='opening' || fallback.phase()==='opening') return 'Opening microphone'
    return ''
  }
  return { start, cancel, finish, status }
}
