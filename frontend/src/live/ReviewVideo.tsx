import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { Camera, Check, Circle, CircleCheck } from './Icons'
import { fileUrl } from '../lib/path'
import { frameTarget, timecode, videoFrame } from './frames'
import './review.css'

export function ReviewVideo(props: {
  path: string
  sessionId?: string
  inline?: boolean
  visible?: boolean
  restore?: (e:Event) => void
  save?: () => void
  progress?: () => void
  failed?: () => void
}) {
  const origin = props.sessionId
  const [auto, setAuto] = createSignal(!!props.inline)
  const [paused, setPaused] = createSignal(true)
  const [available, setAvailable] = createSignal(false)
  const [notice, setNotice] = createSignal('')
  const [added, setAdded] = createSignal(false)
  let video!: HTMLVideoElement
  let played = false, disposed = false, serial = 0, hiddenPause = false
  let lastCaptured = -1
  const canReview = () => !!origin && origin === props.sessionId && !!frameTarget(origin)
  const shown = () => props.visible !== false && !document.hidden && !disposed
  function report(message: string, ok = false) { setAdded(ok); setNotice(message) }

  async function capture(manual = false) {
    if (!shown() || !canReview() || !video.paused || (!manual && video.ended)) return
    if (video.seeking || video.readyState < 2) {
      if (manual) report('Play or seek to a frame first.')
      return
    }
    if (!manual && (!auto() || !played || Math.abs(lastCaptured-video.currentTime) < 0.001)) return
    const id = props.sessionId, sink = frameTarget(id)
    if (!sink?.ready()) { report('Wait for the current send, then tap Add frame.'); return }
    const note = {path:props.path, seconds:video.currentTime}
    const attempt = ++serial
    report('Saving frame…')
    const pending = videoFrame(video).then(jpeg => {
      if (attempt !== serial || sink !== frameTarget(id) || props.sessionId !== id) return false
      if (!sink.accept(note, jpeg)) { report('Tap Add frame to try again.'); return false }
      lastCaptured = note.seconds
      if (!disposed) report('Added ' + timecode(note.seconds), true)
      return true
    }).catch(error => {
      console.warn('[video] frame capture failed', error)
      if (!disposed && attempt===serial) report('Couldn’t read this frame.')
      return false
    })
    sink.pending = pending
    await pending
    if (sink.pending === pending) sink.pending = undefined
  }

  function seeked() {
    props.save?.()
    if (!shown() || !video.paused || !played || !auto()) return
    // Register the pending JPEG before a quick Send can use the old frame.
    void capture()
  }
  function pausedHere() {
    setPaused(true)
    props.save?.()
    if (hiddenPause) { hiddenPause = false; return }
    if (shown()) void capture()
  }
  createEffect(() => {
    if (props.visible===false && video && !video.paused) {
      hiddenPause = true
      video.pause()
    }
  })
  onMount(() => {
    const sink = frameTarget(props.sessionId)
    setAvailable(!!sink)
    // Composer registration may follow the message in the same render.
    queueMicrotask(() => { if (!disposed) setAvailable(canReview()) })
    onCleanup(() => {
      disposed = true
      video.pause()
    })
  })

  return <div class="frame-review" classList={{ 'in-reply': !!props.inline }}>
    <video src={fileUrl(props.path)} controls playsinline preload="metadata"
      ref={video} aria-label={props.path.split('/').pop()}
      onLoadedMetadata={e => props.restore?.(e)} onTimeUpdate={() => props.progress?.()}
      onPlaying={() => { played = true; hiddenPause = false; lastCaptured = -1; setPaused(false); report('') }}
      onPause={pausedHere} onSeeked={seeked} onError={() => props.failed?.()}/>
    <Show when={available() && props.sessionId === origin}>
      <div class="frame-actions">
        <button type="button" class="frame-auto" aria-pressed={auto()}
          title="Each pause replaces the previous unsent frame from this film"
          onClick={() => {
            const next = !auto()
            setAuto(next)
            report(next ? 'Next pause adds a frame' : 'Automatic frames off')
          }}>
          {auto() ? <CircleCheck size={16}/> : <Circle size={16}/>}Frame on pause
        </button>
        <span role="status" title={notice()}>{added() && <Check size={14}/>}{notice()}</span>
        <button type="button" class="frame-add" disabled={!paused()} title="Add this frame to the chat draft" aria-label="Add frame"
          onClick={() => void capture(true)}><Camera size={17}/><span>Add frame</span></button>
      </div>
    </Show>
  </div>
}
