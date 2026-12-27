import { createEffect, createSignal, on, onCleanup, onMount, Show, untrack } from 'solid-js'
import { Maximize2, Minimize2, Pin, PinOff, X } from './Icons'
import { fileUrl } from '../lib/path'
import { liveLink } from './protocol'
import { useLiveThread, type LiveDocument } from './thread'
import { LiveHtml } from './LiveHtml'
import { ReviewVideo } from './ReviewVideo'

// Enhance the same sanitized anchors that Feather uses for normal file links.
// A code block, a tool trace or a partial streaming response can't start a page.
export function LiveSlot(props: {bubble: HTMLElement; row: string; cwd?: string; sessionId: string; last: boolean}) {
  const thread = useLiveThread()
  if (!thread) return null
  createEffect(on(() => props.cwd, cwd => {
    const buttons: HTMLButtonElement[] = []
    const anchors = props.bubble.querySelectorAll<HTMLAnchorElement>(':scope > .markdown a[data-local-file]')
    let auto: LiveDocument | undefined
    for (const a of anchors) {
      const raw = a.dataset.localFile
      if (!raw || a.getAttribute('href') !== fileUrl(raw) || a.closest('pre,code')) continue
      const link = liveLink(raw, cwd)
      if (!link) continue
      const title = a.textContent?.trim().slice(0,120) || link.path.split('/').pop()!
      const follow = link.inProject && a.dataset.localFragment === 'live'
      const doc = {...link, title, row:props.row, follow}
      // Require an explicit click ("Open here") before running HTML inside a reply;
      // #live still enables companion-file watching once opened.
      if (follow && link.kind !== 'html') auto ??= doc
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'live-open'
      button.textContent = doc.kind === 'html' ? 'Open here' : 'Review here'
      button.setAttribute('aria-label', button.textContent + ' · ' + title)
      button.title = (doc.kind === 'html' ? 'Run interactive HTML' : 'Review video') + ' in this reply'
      button.onclick = () => thread.open(doc)
      createEffect(() => {
        const open = thread.current()
        button.hidden = open?.row === doc.row && open.path === doc.path
      })
      a.after(button)
      buttons.push(button)
    }
    if (auto && props.last) {
      const doc = auto
      queueMicrotask(() => {
        if (buttons[0]?.isConnected && props.last) thread.open(doc, true)
      })
    }
    onCleanup(() => buttons.forEach(b => b.remove()))
  }))
  onCleanup(() => { if (untrack(thread.current)?.row === props.row) thread.close() })
  const mine = () => thread.current()?.row === props.row ? thread.current() : undefined
  return <Show keyed when={mine()}>{doc => <LiveCard doc={doc} sessionId={props.sessionId}/>}</Show>
}

function LiveCard(props: {doc: LiveDocument; sessionId: string}) {
  const thread = useLiveThread()!
  const [intersecting, setIntersecting] = createSignal(false)
  const visible = () => intersecting() && thread.visible()
  const pinned = () => thread.layout() === 'pinned'
  const large = () => thread.layout() === 'large'
  let body!: HTMLDivElement, close!: HTMLButtonElement
  onMount(() => {
    const observer = new IntersectionObserver(entries => {
      const current = entries[entries.length-1]
      setIntersecting(current.isIntersecting && current.intersectionRect.height > 0)
    })
    observer.observe(body)
    onCleanup(() => observer.disconnect())
  })
  // Do not trap keyboard or screen-reader users behind an expanded player.
  createEffect(() => {
    if (!large()) return
    const threadRoot = body.closest('.live-thread')
    const others = [...(threadRoot?.querySelectorAll<HTMLElement>('.chat-column > *, .composer') || [])]
      .filter(el => !el.contains(body) && !el.inert)
    others.forEach(el => { el.inert = true })
    close.focus({preventScroll:true})
    onCleanup(() => others.forEach(el => { el.inert = false }))
  })
  return <section class="live-card" data-place={thread.layout()} aria-label={props.doc.title}>
    <header class="live-heading">
      <strong title={props.doc.path}>{props.doc.title}</strong>
      <Show when={!large()}>
        <button type="button" class="live-pin" onClick={thread.pin} aria-pressed={pinned()}
          title={pinned() ? 'Return to this message' : 'Keep in view while chatting'}>
          {pinned() ? <PinOff size={16}/> : <Pin size={16}/>}{pinned() ? 'Unpin' : 'Pin'}
        </button>
      </Show>
      <button type="button" onClick={thread.expand} title={large() ? 'Shrink' : 'Expand'}
        aria-label={large() ? 'Shrink' : 'Expand'}>{large() ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}</button>
      <button type="button" ref={close} onClick={thread.close} title="Close" aria-label="Close preview"><X size={19}/></button>
    </header>
    <div ref={body} class="live-body">
      {props.doc.kind === 'video' ?
        <ReviewVideo path={props.doc.path} sessionId={props.sessionId} inline visible={visible()}/> :
        <LiveHtml doc={props.doc} visible={visible()}/>}
    </div>
  </section>
}
