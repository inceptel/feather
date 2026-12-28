// The terminal view shows a tmux client, which always draws on the alternate
// screen, so the browser never holds any history to scroll. The history lives
// in the agent's own screen (Claude, Codex) or in tmux (the rest). This turns
// a swipe or a mouse wheel into whatever that owner understands.
export type ScrollKind = 'wheel' | 'page' | 'history' | 'shell'

export function scrollKind(agent: string | undefined, mode: 'session' | 'shell'): ScrollKind {
  if (mode === 'shell') return 'shell'
  return agent === 'claude' ? 'wheel' : agent === 'codex' ? 'page' : 'history'
}

type Screen = { cols: number; rows: number; rowHeight: number }

export function createScroller(kind: ScrollKind, io: {
  send: (keys: string) => void
  openHistory: () => void
  screen: () => Screen
}) {
  let rest = 0
  let mouse: 'off' | 'asked' | 'on' = 'off'
  return {
    kind,
    reset() { rest = 0 },
    // `px` is how far to move; above zero goes back to older text.
    move(px: number) {
      if (rest && Math.sign(px) !== Math.sign(rest)) rest = 0
      rest += px
      const { cols, rows, rowHeight } = io.screen()
      if (kind === 'history') {
        if (rest > rowHeight * 2) { rest = 0; io.openHistory() }
        return
      }
      // Claude moves one row for a wheel tick and tmux moves five. A page key moves most of a screen.
      const step = kind === 'page' ? Math.max(rowHeight * 4, rows * rowHeight * .4) : rowHeight * (kind === 'shell' ? 5 : 1)
      const n = Math.trunc(rest / step)
      if (!n) return
      rest -= n * step
      const count = Math.min(Math.abs(n), 20)
      if (kind === 'page') { io.send((n > 0 ? '\x1b[5~' : '\x1b[6~').repeat(count)); return }
      // tmux keeps the shell's history and only takes the wheel once its mouse option is on.
      // It takes keys that arrive together for pasted text, so the command goes in two parts.
      if (kind === 'shell' && mouse !== 'on') {
        if (mouse === 'off') {
          mouse = 'asked'
          io.send('\x02:')
          setTimeout(() => io.send('set mouse on\r'), 50)
          setTimeout(() => { mouse = 'on' }, 120)
        }
        return
      }
      const at = `${Math.max(1, cols >> 1)};${Math.max(1, Math.floor(rows / 3))}M`
      io.send(`\x1b[<${n > 0 ? 64 : 65};${at}`.repeat(count))
    },
  }
}

// Swipes follow the finger and glide on release. The terminal library opens the
// keyboard whenever a finger lifts, so these run first and keep a swipe from
// reaching it. A plain tap still does, and is the way to start typing.
export function attachSwipe(host: HTMLElement, move: (px: number) => void, reset: () => void, glides: () => boolean) {
  let last = 0, at = 0, speed = 0, from = 0, active = false, caught = false, frame = 0
  const stop = () => { cancelAnimationFrame(frame); frame = 0 }
  const start = (e: TouchEvent) => {
    caught = !!frame // a touch that stops a glide is not a tap
    stop(); reset()
    active = false; speed = 0
    from = last = e.touches[0]?.clientY ?? 0
    at = e.timeStamp
  }
  const drag = (e: TouchEvent) => {
    if (e.touches.length !== 1) return
    const y = e.touches[0]!.clientY
    if (!active && Math.abs(y - from) < 8) return
    if (!active) {
      active = true
      const typing = document.activeElement
      if (typing instanceof HTMLElement && host.contains(typing)) typing.blur()
    }
    e.preventDefault()
    const dt = Math.max(1, e.timeStamp - at)
    speed = speed * .6 + ((y - last) / dt) * .4
    move(y - last)
    last = y; at = e.timeStamp
  }
  const end = (e: TouchEvent) => {
    if (!active && !caught) return
    e.preventDefault()
    e.stopPropagation()
    if (!active) return
    active = false
    if (!glides() || e.type === 'touchcancel' || e.timeStamp - at > 80 || Math.abs(speed) < .3) return
    let then = performance.now()
    const glide = (now: number) => {
      const dt = Math.min(50, now - then); then = now
      move(speed * dt)
      speed *= Math.exp(-dt / 325)
      frame = Math.abs(speed) > .05 ? requestAnimationFrame(glide) : 0
    }
    frame = requestAnimationFrame(glide)
  }
  host.addEventListener('touchstart', start, { passive: true })
  host.addEventListener('touchmove', drag, { passive: false })
  host.addEventListener('touchend', end, { passive: false, capture: true })
  host.addEventListener('touchcancel', end, { passive: false, capture: true })
  return () => {
    stop()
    host.removeEventListener('touchstart', start)
    host.removeEventListener('touchmove', drag)
    host.removeEventListener('touchend', end, { capture: true })
    host.removeEventListener('touchcancel', end, { capture: true })
  }
}
