import { createEffect, createSignal, on, onCleanup, untrack } from 'solid-js'

/** Keeps a closing panel on screen until its exit animation has played. */
export function createPresence(open: () => boolean, ms = 180) {
  const [shown, setShown] = createSignal(untrack(open))
  let timer: ReturnType<typeof setTimeout> | undefined
  createEffect(on(open, now => {
    clearTimeout(timer)
    if (now) setShown(true)
    else if (untrack(shown)) timer = setTimeout(() => setShown(false), ms)
  }))
  onCleanup(() => clearTimeout(timer))
  return { shown, closing: () => shown() && !open() }
}
