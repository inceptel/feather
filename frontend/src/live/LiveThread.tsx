import { createEffect, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { LiveContext, type Layout, type LiveDocument } from './thread'
import { reactions } from './reactions'
import './live.css'

export function LiveThread(props: {sessionId: string; active?: boolean; children: JSX.Element}) {
  const [current, setCurrent] = createSignal<LiveDocument>()
  const [layout, setLayout] = createSignal<Layout>('reply')
  const [moved, setMoved] = createSignal(false)
  const [shown, setShown] = createSignal(!document.hidden)
  let root!: HTMLDivElement, motion: ReturnType<typeof reactions> | undefined
  let receive: ((files:File[]) => void) | undefined
  let previous: Layout = 'reply', dismissed = ''
  const visible = () => props.active !== false && shown()
  const undo = () => motion?.undo()
  function place(next: Layout) {
    undo()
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
    receive = undefined
    undo()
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
  createEffect(() => { if (!visible()) undo() })
  onMount(() => {
    motion = reactions(root, setMoved)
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
      undo()
    })
  })
  return <LiveContext.Provider value={{
    current, layout, open, close, pin, expand, visible, undo,
    react: action => { if (visible() && layout() !== 'large') motion?.react(action) },
    connect(fn) {
      receive = fn
      return () => { if (receive === fn) receive = undefined }
    },
    share: (id, files) => { if (visible() && props.sessionId === id) receive?.(files) },
  }}>
    <div ref={root} class="live-thread" data-layout={current() ? layout() : undefined}>
      {props.children}
      <Show when={moved()}>
        <div class="clock-landing">
          <div class="clock-landing-inner">
            <span role="status">History moved</span>
            <button type="button" onClick={undo}>Undo</button>
          </div>
        </div>
      </Show>
    </div>
  </LiveContext.Provider>
}
