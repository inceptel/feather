import { onCleanup, onMount } from 'solid-js'

/** Slides one highlight between the choices of a segmented control, so the selection moves instead of blinking. */
export function glide(root: () => HTMLElement, selector: string) {
  onMount(() => {
    const box = root()
    const pill = document.createElement('i')
    pill.className = 'glide'
    pill.setAttribute('aria-hidden', 'true')
    box.classList.add('glides')
    box.append(pill)
    let shown = false, frame = 0
    function place() {
      frame = 0
      if (!pill.isConnected) box.append(pill)
      const el = box.querySelector<HTMLElement>(selector)
      if (!el || !el.offsetWidth) { pill.style.opacity = '0'; shown = false; return }
      let x = 0, y = 0
      for (let at: HTMLElement | null = el; at && at !== box; at = at.offsetParent as HTMLElement | null) { x += at.offsetLeft; y += at.offsetTop }
      // Arrive in place the first time. Only later moves are animated.
      pill.style.transition = shown ? '' : 'none'
      pill.style.transform = `translate(${x}px, ${y}px)`
      pill.style.width = el.offsetWidth + 'px'
      pill.style.height = el.offsetHeight + 'px'
      pill.style.opacity = '1'
      shown = true
    }
    const soon = () => { frame ||= requestAnimationFrame(place) }
    const changes = new MutationObserver(list => { if (list.some(m => m.target !== pill)) soon() })
    changes.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-current', 'aria-selected', 'aria-pressed'] })
    const size = new ResizeObserver(soon)
    size.observe(box)
    void document.fonts?.ready.then(soon)
    place()
    onCleanup(() => { cancelAnimationFrame(frame); changes.disconnect(); size.disconnect(); pill.remove() })
  })
}
