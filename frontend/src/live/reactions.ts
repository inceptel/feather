import type { Effect } from './protocol'

// Only Feather decides which controls can move, and which area is clear.
// Translate the original button so its keyboard behaviour and handler survive.
export function reactions(root: HTMLElement, announce: (moved: boolean) => void) {
  let button: HTMLElement | null = null, observer: ResizeObserver | undefined
  let animation: Animation | undefined
  let right = true, offset = 0, last = -Infinity
  function undo() {
    observer?.disconnect()
    animation?.cancel()
    if (button) {
      button.style.removeProperty('translate')
      button.classList.remove('in-flight')
      button = null
    }
    announce(false)
    delete root.dataset.landing
  }
  function position() {
    const space = root.querySelector<HTMLElement>('.clock-landing-inner')
    if (!button || !space) return
    if (!button.isConnected || button.closest('.composer-fullscreen') || root.clientHeight < 280) {
      undo()
      return
    }
    button.style.removeProperty('translate')
    const a = space.getBoundingClientRect(), b = button.getBoundingClientRect()
    const near = a.left + 5, far = a.right - b.width - 5
    if (!b.width || far - near < 110) { undo(); return }
    const l = Math.max(near, b.left - 60)
    const r = Math.min(far, b.left + 325)
    const x = (right ? r - offset : l + offset) - b.left
    const y = a.top + (a.height - b.height) / 2 - b.top
    root.dataset.landing = right ? 'right' : 'left'
    button.style.translate = Math.round(x) + 'px ' + Math.round(y) + 'px'
  }

  function react(action: Effect) {
    if (performance.now() - last < 400 || root.querySelector('.composer-fullscreen')) return
    const label = action === 'pulse-attach' ? 'Attach files or paste image' : 'Sent message history'
    const target = root.querySelector<HTMLElement>(`.composer button[aria-label="${label}"]`)
    if (!target || target.ariaExpanded === 'true') return
    last = performance.now()
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (action === 'move-history') {
      right = button ? !right : true
      offset = Math.random() * 36
      button = target
      announce(true)
      target.classList.add('in-flight')
      position()
      if (!button) return
      observer?.disconnect()
      observer = new ResizeObserver(position)
      observer.observe(root)
      observer.observe(target.closest('.composer')!)
      observer.observe(root.querySelector('.clock-landing-inner')!)
    }
    animation?.cancel()
    animation = target.animate([
      {boxShadow:'0 0 0 3px var(--warn)', scale:reduce ? '1' : '1.16'},
      {boxShadow:'0 0 0 0 transparent', scale:'1'},
    ], {duration:640})
  }
  return { react, undo }
}
