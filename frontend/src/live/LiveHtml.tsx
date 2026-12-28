import { Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { type LiveDocument, useLiveThread } from './thread'
import { pageSource } from './sandbox'

export function LiveHtml(props: {doc: LiveDocument; visible: boolean}) {
  const thread = useLiveThread()!
  const [connected, setConnected] = createSignal(false)
  const [error, setError] = createSignal('')
  let iframe!: HTMLIFrameElement, port: MessagePort | undefined
  let timeout = 0, loads = 0, disposed = false
  let url: string | undefined
  function stop(message?: string) {
    clearTimeout(timeout)
    port?.close()
    port = undefined
    setConnected(false)
    if (url) { URL.revokeObjectURL(url); url = undefined }
    if (message) setError(message)
  }
  function incoming({data}: MessageEvent) {
    if (disposed || !port) return
    if (data === 'leave') stop('This page navigated away. Reopen it from the link.')
    if (data === 'escape' && props.visible && thread.layout() === 'large') thread.expand()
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
      stop()
    })
  })
  createEffect(() => {
    if (connected()) port?.postMessage(props.visible)
  })

  return <Show when={!error()} fallback={<span class="live-error" role="status">{error()}</span>}>
    <iframe ref={iframe} sandbox="allow-scripts" referrerpolicy="no-referrer" title={props.doc.title}
      onLoad={() => { if (url && ++loads > 1) stop('This page navigated away. Reopen it from the link.') }}/>
  </Show>
}
