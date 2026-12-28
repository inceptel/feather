import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import { Expand, Scan, Shrink } from 'lucide-solid'
import '../styles/fullscreen.css'

type AppleVideo = HTMLVideoElement & {
  webkitSupportsFullscreen?: boolean
  webkitDisplayingFullscreen?: boolean
  webkitEnterFullscreen?: () => void
  webkitExitFullscreen?: () => void
}
type AppleDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitFullscreenEnabled?: boolean
  webkitExitFullscreen?: () => void
}
type Viewer = HTMLElement & { webkitRequestFullscreen?: () => void }

// A fixed, edge-to-edge viewer is always available, including in an iPhone
// Home Screen app. Request native presentation in the same tap where supported.
// Keep the original video, iframe or PDF mounted throughout the transition.
export function createFileFullscreen(ref: () => Viewer) {
  const [active, setActive] = createSignal(false)
  const [quiet, setQuiet] = createSignal(false)
  const [fill, setFill] = createSignal(false)
  const doc = document as AppleDocument
  const nativeElement = () => doc.fullscreenElement || doc.webkitFullscreenElement
  let owner = false
  let movie: AppleVideo | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  function reveal() {
    clearTimeout(timer)
    setQuiet(false)
    // An iframe can't forward taps reliably, so keep its exit visible.
    if (!active() || (!movie && !ref().querySelector('.pdf'))) return
    timer = setTimeout(() => {
      if (movie?.paused || ref().querySelector('input:focus, button:focus-visible')) return
      setQuiet(true)
    }, 2800)
  }

  function reset() {
    clearTimeout(timer)
    movie?.removeEventListener('webkitendfullscreen', reset)
    movie = null
    owner = false
    setActive(false)
    setQuiet(false)
    setFill(false)
  }

  function exit() {
    const video = movie
    const ours = nativeElement() === ref()
    reset()
    try {
      if (video?.webkitDisplayingFullscreen) video.webkitExitFullscreen?.()
      if (ours) {
        if (doc.exitFullscreen) void doc.exitFullscreen().catch(report)
        else doc.webkitExitFullscreen?.()
      }
    } catch (error) { report(error) }
  }

  function changed() {
    const element = nativeElement()
    if (element === ref()) {
      if (!active()) { exit(); return }
      owner = true
    } else if (owner && !element) reset()
  }

  function report(error: unknown) {
    // A denied or unsupported native request leaves the in-app view intact.
    if (!(error instanceof TypeError || error instanceof DOMException))
      console.warn('[reader] system full screen unavailable', error)
  }

  function enter() {
    const viewer = ref()
    movie = viewer.querySelector('video')
    setActive(true)
    reveal()
    if (movie?.webkitEnterFullscreen && movie.webkitSupportsFullscreen !== false) {
      try {
        movie.addEventListener('webkitendfullscreen', reset)
        movie.webkitEnterFullscreen()
        return
      } catch (error) {
        movie.removeEventListener('webkitendfullscreen', reset)
        report(error)
      }
    }
    try {
      if (doc.fullscreenEnabled !== false && viewer.requestFullscreen) {
        void viewer.requestFullscreen({ navigationUI: 'hide' }).then(changed, report)
      } else if (doc.webkitFullscreenEnabled !== false) viewer.webkitRequestFullscreen?.()
    } catch (error) { report(error) }
  }

  onMount(() => {
    const viewer = ref()
    const hover = matchMedia('(any-hover: hover)')
    const keys = (e: KeyboardEvent) => {
      if (!active()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        exit()
      } else reveal()
    }
    const pointer = (e: PointerEvent) => {
      // Touch-only WebKit can synthesize a mouse move during rotation.
      if (!active() || (e.type === 'pointermove' && (!hover.matches || e.pointerType !== 'mouse'))) return
      if (movie || e.type === 'pointermove') reveal()
    }
    const tap = (e: MouseEvent) => {
      if (!active() || !(e.target instanceof Element)) return
      if (e.target.closest('.pdf-scroll') && !e.target.closest('a,button,input') && !quiet()) {
        clearTimeout(timer)
        setQuiet(true)
      } else reveal()
    }
    const wake = () => { if (active()) reveal() }
    document.addEventListener('fullscreenchange', changed)
    document.addEventListener('webkitfullscreenchange', changed)
    window.addEventListener('keydown', keys, true)
    viewer.addEventListener('pointermove', pointer)
    viewer.addEventListener('pointerdown', pointer)
    viewer.addEventListener('click', tap)
    viewer.addEventListener('pause', wake, true)
    viewer.addEventListener('play', wake, true)
    viewer.addEventListener('focusin', wake)
    viewer.addEventListener('focusout', wake)
    onCleanup(() => {
      document.removeEventListener('fullscreenchange', changed)
      document.removeEventListener('webkitfullscreenchange', changed)
      window.removeEventListener('keydown', keys, true)
      viewer.removeEventListener('pointermove', pointer)
      viewer.removeEventListener('pointerdown', pointer)
      viewer.removeEventListener('click', tap)
      viewer.removeEventListener('pause', wake, true)
      viewer.removeEventListener('play', wake, true)
      viewer.removeEventListener('focusin', wake)
      viewer.removeEventListener('focusout', wake)
      if (active()) exit()
    })
  })

  return { active, toggle: () => active() ? exit() : enter(),
    video: () => active() && !!movie, fill, toggleFill: () => setFill(v => !v),
    classes: () => ({ 'viewer-full': active(), 'viewer-quiet': active() && quiet(), 'viewer-fill': fill() }) }
}

export function FullscreenButton(props: { view: ReturnType<typeof createFileFullscreen> }) {
  const label = () => props.view.active() ? 'Exit full screen' : 'Full screen'
  const scale = () => props.view.fill() ? 'Fit whole movie' : 'Fill screen (crop edges)'
  return <>
    <Show when={props.view.video()}>
      <button type="button" class="viewer-toggle viewer-scale" aria-label={scale()} title={scale()} onClick={props.view.toggleFill}>
        <Scan size={18}/><span>{props.view.fill() ? 'Fit' : 'Fill'}</span>
      </button>
    </Show>
    <button type="button" class="viewer-toggle" aria-label={label()} title={label()} onClick={props.view.toggle}>
      <Show when={props.view.active()} fallback={<><Expand size={18}/><span>Full screen</span></>}>
        <Shrink size={19}/><span>Done</span>
      </Show>
    </button>
  </>
}
