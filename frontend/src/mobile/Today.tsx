import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'

// Today is its own small page on the same address. It stays loaded behind the
// other views so it opens at once and can keep the count in the dock current.
export function createToday() {
  const [count, setCount] = createSignal(0)
  const [ready, setReady] = createSignal(false)
  const [full, setFull] = createSignal(false)
  let frame: HTMLIFrameElement | undefined
  let start = /^#today\/(\w+)$/.exec(location.hash)?.[1] || ''
  onMount(() => {
    const heard = (e: MessageEvent) => {
      if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow) return
      if (Number.isInteger(e.data?.waiting)) setCount(e.data.waiting)
      if (typeof e.data?.full === 'boolean') setFull(e.data.full)
      if (typeof e.data?.open === 'string' && e.data.open.startsWith('#')) location.hash = e.data.open
    }
    window.addEventListener('message', heard)
    const timer = setTimeout(() => setReady(true), 1200)
    onCleanup(() => { clearTimeout(timer); window.removeEventListener('message', heard) })
  })
  return {
    count, ready, full,
    src: () => '/today/' + (start ? '#' + start : ''),
    mount: (el: HTMLIFrameElement) => { frame = el },
    // The page cannot tell by itself that another view is covering it.
    shown: (on: boolean) => frame?.contentWindow?.postMessage({ shown: on }, location.origin),
    // Opens a part of the page, or its front when no part is named.
    show(part = '') {
      if (frame?.contentWindow) frame.contentWindow.location.hash = part
      else start = part
    },
  }
}

export function TodayView(props: { today: ReturnType<typeof createToday>; active: boolean }) {
  createEffect(() => {
    props.today.shown(props.active)
    document.documentElement.classList.toggle('today-full', props.active && props.today.full())
  })
  onCleanup(() => document.documentElement.classList.remove('today-full'))
  return <iframe class="today-view" classList={{ away: !props.active }} title="Today" src={props.today.src()} ref={props.today.mount}/>
}
