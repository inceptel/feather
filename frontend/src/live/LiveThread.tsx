import { createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js'
import { LiveContext, type Layout, type LiveDocument } from './thread'
import './live.css'

export function LiveThread(props: {sessionId: string; active?: boolean; children: JSX.Element}) {
  const [current, setCurrent] = createSignal<LiveDocument>()
  const [layout, setLayout] = createSignal<Layout>('reply')
  const [shown, setShown] = createSignal(!document.hidden)
  let root!: HTMLDivElement
  let previous: Layout = 'reply', dismissed = ''
  const visible = () => props.active !== false && shown()
  function place(next: Layout) {
    setLayout(next)
    const doc = current()
    requestAnimationFrame(() => {
      if (!doc || doc !== current() || next !== layout()) return
      const feed = root.querySelector('.msg-wrap > .scroll-body')
      if (next === 'pinned' && feed) feed.scrollTop = feed.scrollHeight
      if (next === 'reply') root.querySelector('.live-card')?.scrollIntoView({block:'nearest'})
    })
  }
  function close() {
    dismissed = current()?.row || ''
    setCurrent(undefined)
    setLayout('reply')
  }
  function open(doc: LiveDocument, automatic = false) {
    if (automatic && (current() || dismissed === doc.row || !visible())) return
    const same = current()?.path === doc.path && current()?.row === doc.row
    if (!same) {
      close()
      setCurrent(doc)
    }
    if (!automatic) place('reply')
  }
  function expand() {
    if (layout() === 'large') { place(previous); return }
    previous = layout()
    place('large')
  }
  const pin = () => place(layout() === 'pinned' ? 'reply' : 'pinned')
  createEffect(on(() => props.sessionId, () => { close(); dismissed = '' }, {defer:true}))
  onMount(() => {
    const visibility = () => setShown(!document.hidden)
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && layout() === 'large' && visible() && !document.fullscreenElement &&
          !document.querySelector('.modal, .composer-fullscreen')) {
        e.preventDefault()
        e.stopPropagation()
        expand()
      }
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('keydown', escape, true)
    onCleanup(() => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('keydown', escape, true)
    })
  })
  return <LiveContext.Provider value={{
    current, layout, open, close, pin, expand, visible,
  }}>
    <div ref={root} class="live-thread" data-layout={current() ? layout() : undefined}>
      {props.children}
    </div>
  </LiveContext.Provider>
}
