import { onCleanup } from 'solid-js'

// Phone browsers can suspend a standalone app without unmounting its views.
export function preservePosition(save: () => void) {
  const visibility = () => { if (document.hidden) save() }
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('pagehide', save)
  onCleanup(() => {
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('pagehide', save)
    save()
  })
}
