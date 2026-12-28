import { createEffect, createSignal, onCleanup } from 'solid-js'

export function createInboxClock(active: () => boolean) {
  const [rowTime, setRowTime] = createSignal(Date.now())
  createEffect(() => {
    if (!active()) return
    const tick = () => setRowTime(Date.now())
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      clearInterval(timer)
      if (document.hidden) return
      tick()
      timer = setInterval(tick, 1000)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    onCleanup(() => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    })
  })
  return rowTime
}
