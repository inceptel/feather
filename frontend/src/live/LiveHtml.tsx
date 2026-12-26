import { Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { Circle, CircleCheck } from './Icons'
import { type LiveDocument, useLiveThread } from './thread'
import { parseRules, shareable, type Rules } from './protocol'
import { pageSource, watchSettings } from './sandbox'

export function LiveHtml(props: {doc: LiveDocument; visible: boolean}) {
  const thread = useLiveThread()!
  const [connected, setConnected] = createSignal(false)
  const [error, setError] = createSignal('')
  const [wantsFiles, setWantsFiles] = createSignal(false)
  const [sharing, setSharing] = createSignal(false)
  const [watch, setWatch] = createSignal(props.doc.follow)
  const [failed, setFailed] = createSignal(false)
  const [effects, setEffects] = createSignal(false)
  const [rules, setRules] = createSignal<Rules>(parseRules('{}'))
  const [warning, setWarning] = createSignal('')
  const hasActions = () => rules().on.size + rules().increases.size > 0
  let iframe!: HTMLIFrameElement, port: MessagePort | undefined
  let timeout = 0, warnTimeout = 0, loads = 0, disposed = false
  let url: string | undefined, previousData: string | undefined
  function stop(message?: string) {
    clearTimeout(timeout)
    clearTimeout(warnTimeout)
    port?.close()
    port = undefined
    setConnected(false)
    setEffects(false)
    setSharing(false)
    thread.undo()
    if (url) { URL.revokeObjectURL(url); url = undefined }
    if (message) setError(message)
  }
  function apply(next: Rules) {
    if (!port) return
    setRules(next)
    port.postMessage({kind:'observe', value:[...next.increases.keys()]})
    const data = JSON.stringify(next.data)
    if (data !== previousData && data !== undefined) port.postMessage({kind:'data', value:next.data})
    previousData = data
    if (!hasActions()) { setEffects(false); thread.undo() }
  }
  function incoming({data}: MessageEvent) {
    if (disposed || !port || !data) return
    if (data.kind === 'leave') { stop('This page navigated away. Reopen it from the link.'); return }
    if (data.kind === 'files') {
      setWantsFiles(data.enabled === true)
      if (!wantsFiles()) setSharing(false)
      return
    }
    if (data.kind === 'watch') { if (props.doc.inProject) setWatch(true); return }
    if (!props.visible) return
    if (data.kind === 'escape' && thread.layout() === 'large') { thread.expand(); return }
    if (!effects() || failed() || typeof data.name !== 'string') return
    const action = data.kind === 'event' ? rules().on.get(data.name)
      : data.kind === 'increase' ? rules().increases.get(data.name) : undefined
    if (action) thread.react(action)
  }
  function connect(e: MessageEvent) {
    if (disposed || !url || port || e.source !== iframe.contentWindow || e.origin !== 'null' ||
        e.data !== 'feather.live.v1' || e.ports.length !== 1) return
    window.removeEventListener('message', connect)
    port = e.ports[0]
    port.onmessage = incoming
    clearTimeout(timeout)
    setConnected(true)
  }
  onMount(() => {
    const controller = new AbortController()
    window.addEventListener('message', connect)
    const detach = thread.connect(files => {
      if (!sharing() || !props.visible || !port || !wantsFiles()) return
      for (const file of files) {
        if (shareable(file)) port.postMessage({kind:'file', value:file})
        else {
          setWarning('Only images and text up to 8 MB go to this page.')
          clearTimeout(warnTimeout)
          warnTimeout = window.setTimeout(() => setWarning(''), 5000)
        }
      }
    })
    void pageSource(props.doc.path, controller.signal).then(source => {
      if (disposed) return
      // An opaque document with its own URL keeps the surrounding chat URL
      // out of document.baseURI. Grant only scripts, never same-origin.
      url = URL.createObjectURL(new Blob([source], {type:'text/html'}))
      iframe.src = url
      timeout = window.setTimeout(() => stop('Couldn’t start the page. Try the original link.'), 8000)
    }).catch(err => {
      if (disposed) return
      console.warn('[live] preview unavailable', err)
      stop(err.message === 'File too large' ? 'Open the original link for HTML over 2 MB.' : 'Couldn’t open this page. Try the original link.')
    })
    onCleanup(() => {
      disposed = true
      controller.abort()
      window.removeEventListener('message', connect)
      detach()
      stop()
    })
  })
  createEffect(() => {
    if (connected()) port?.postMessage({kind:'visibility', value:props.visible})
  })
  createEffect(() => {
    if (connected() && watch() && props.visible) {
      onCleanup(watchSettings(props.doc.path, apply, setFailed))
    }
  })
  createEffect(() => { if (!props.visible || !effects() || failed()) thread.undo() })

  return <Show when={!error()} fallback={<span class="live-error" role="status">{error()}</span>}>
    <iframe ref={iframe} sandbox="allow-scripts" referrerpolicy="no-referrer" title={props.doc.title}
      onLoad={() => { if (url && ++loads > 1) stop('This page navigated away. Reopen it from the link.') }}/>
    <Show when={connected() && (wantsFiles() || hasActions() || failed())}>
      <div class="live-permissions">
        <Show when={wantsFiles()}>
          <button type="button" aria-pressed={sharing()} title="Only enable for a page you trust. New images and text up to 8 MB are shared while it’s in view."
            onClick={() => setSharing(v => !v)}>
            {sharing() ? <CircleCheck size={16}/> : <Circle size={16}/>}{sharing() ? 'Sharing new files' : 'Share new files'}
          </button>
        </Show>
        <Show when={hasActions() && !failed()}>
          <button type="button" aria-pressed={effects()} title="Let page events move or highlight History, or highlight Attach"
            onClick={() => setEffects(v => !v)}>
            {effects() ? <CircleCheck size={16}/> : <Circle size={16}/>}Chat effects
          </button>
        </Show>
        <Show when={failed()}><span role="status">Checking settings…</span></Show>
      </div>
    </Show>
    <Show when={warning()}><span class="live-warning" role="status">{warning()}</span></Show>
  </Show>
}
