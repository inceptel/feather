import { createSignal, onCleanup, onMount } from 'solid-js'

// Pinch-to-zoom (1x–5x), drag-to-pan, double-tap 2.5x toggle, and Escape-to-close lightbox.
export function Lightbox(props: { src: string; onClose: () => void }) {
  const [scale, setScale] = createSignal(1)
  const [tx, setTx] = createSignal(0)
  const [ty, setTy] = createSignal(0)
  let lastTap = 0
  let pinchStartDist = 0
  let pinchStartScale = 1
  let dragStart: { x: number; y: number; tx: number; ty: number } | null = null

  function reset() { setScale(1); setTx(0); setTy(0) }

  function touchDist(t: TouchList) {
    return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
  }

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      e.preventDefault()
      pinchStartDist = touchDist(e.touches)
      pinchStartScale = scale()
      dragStart = null
    } else if (e.touches.length === 1) {
      const now = Date.now()
      if (now - lastTap < 300) {
        e.preventDefault()
        if (scale() > 1.1) reset()
        else { setScale(2.5); setTx(0); setTy(0) }
        lastTap = 0
        return
      }
      lastTap = now
      if (scale() > 1.05) {
        dragStart = { x: e.touches[0].clientX, y: e.touches[0].clientY, tx: tx(), ty: ty() }
      }
    }
  }

  function onTouchMove(e: TouchEvent) {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault()
      const next = Math.min(5, Math.max(1, pinchStartScale * (touchDist(e.touches) / pinchStartDist)))
      setScale(next)
      if (next <= 1.02) { setTx(0); setTy(0) }
    } else if (e.touches.length === 1 && dragStart) {
      e.preventDefault()
      setTx(dragStart.tx + (e.touches[0].clientX - dragStart.x))
      setTy(dragStart.ty + (e.touches[0].clientY - dragStart.y))
    }
  }

  function onTouchEnd(e: TouchEvent) {
    if (e.touches.length < 2) pinchStartDist = 0
    if (e.touches.length === 0) dragStart = null
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault()
    const next = Math.min(5, Math.max(1, scale() * (e.deltaY < 0 ? 1.15 : 0.87)))
    setScale(next)
    if (next <= 1.02) { setTx(0); setTy(0) }
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') props.onClose() }
    window.addEventListener('keydown', onKey)
    onCleanup(() => window.removeEventListener('keydown', onKey))
  })

  return (
    <div
      class="modal-backdrop"
      style={{ 'touch-action': 'none' }}
      onClick={(e) => { if (e.target === e.currentTarget) props.onClose() }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onWheel={onWheel}
    >
      <button
        type="button"
        class="btn btn-ghost"
        aria-label="Close image"
        style={{ position: 'fixed', top: '12px', right: '12px', 'z-index': '20', background: 'rgba(0,0,0,0.6)', color: '#fff', 'font-size': '20px' }}
        onClick={props.onClose}
      >×</button>
      <img
        src={props.src}
        alt="Preview"
        style={{
          'max-width': '95vw',
          'max-height': '90vh',
          'border-radius': '10px',
          transform: `translate(${tx()}px, ${ty()}px) scale(${scale()})`,
          transition: pinchStartDist || dragStart ? 'none' : 'transform 0.12s ease-out',
          'user-select': 'none',
        }}
        onDblClick={() => scale() > 1.1 ? reset() : setScale(2.5)}
      />
    </div>
  )
}
