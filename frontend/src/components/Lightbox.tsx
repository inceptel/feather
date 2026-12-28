import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { Icon } from './Icon'
import type { InlineImageItem } from '../lib/mediaExtract'

// Pinch-to-zoom (1x–5x), drag-to-pan, double-tap 2.5x toggle, swipe/arrow carousel, and Escape-to-close lightbox.
export function Lightbox(props: {
  images: InlineImageItem[]
  initialIndex?: number
  onClose: () => void
}) {
  const [index, setIndex] = createSignal(props.initialIndex || 0)
  const [scale, setScale] = createSignal(1)
  const [tx, setTx] = createSignal(0)
  const [ty, setTy] = createSignal(0)
  let lastTap = 0
  let pinchStartDist = 0
  let pinchStartScale = 1
  let dragStart: { x: number; y: number; tx: number; ty: number } | null = null
  let swipeStart: { x: number; y: number } | null = null

  createEffect(() => {
    const len = props.images.length
    const init = props.initialIndex || 0
    setIndex(len ? Math.max(0, Math.min(init, len - 1)) : 0)
    reset()
  })

  const hasMultiple = createMemo(() => props.images.length > 1)
  const active = createMemo(() => props.images[Math.min(index(), Math.max(0, props.images.length - 1))])

  function reset() { setScale(1); setTx(0); setTy(0) }

  function goTo(nextIndex: number) {
    const len = props.images.length
    if (!len) return
    setIndex((nextIndex + len) % len)
    reset()
  }

  function step(delta: number) {
    if (!hasMultiple()) return
    goTo(index() + delta)
  }

  function touchDist(t: TouchList) {
    return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
  }

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      e.preventDefault()
      pinchStartDist = touchDist(e.touches)
      pinchStartScale = scale()
      dragStart = null
      swipeStart = null
    } else if (e.touches.length === 1) {
      const now = Date.now()
      if (now - lastTap < 300) {
        e.preventDefault()
        if (scale() > 1.1) reset()
        else { setScale(2.5); setTx(0); setTy(0) }
        lastTap = 0
        swipeStart = null
        return
      }
      lastTap = now
      if (scale() > 1.05) {
        dragStart = { x: e.touches[0].clientX, y: e.touches[0].clientY, tx: tx(), ty: ty() }
        swipeStart = null
      } else if (hasMultiple()) {
        swipeStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }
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
    if (e.touches.length === 0) {
      if (swipeStart && e.changedTouches.length === 1 && scale() <= 1.05) {
        const dx = e.changedTouches[0].clientX - swipeStart.x
        const dy = e.changedTouches[0].clientY - swipeStart.y
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          step(dx < 0 ? 1 : -1)
        }
      }
      dragStart = null
      swipeStart = null
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault()
    const next = Math.min(5, Math.max(1, scale() * (e.deltaY < 0 ? 1.15 : 0.87)))
    setScale(next)
    if (next <= 1.02) { setTx(0); setTy(0) }
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); props.onClose() }
      else if (e.key === 'ArrowLeft' && hasMultiple()) { e.preventDefault(); step(-1) }
      else if (e.key === 'ArrowRight' && hasMultiple()) { e.preventDefault(); step(1) }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => window.removeEventListener('keydown', onKey))
  })

  return (
    <Show when={active()}>{(cur) => (
      <div
        class="modal-backdrop lb-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={cur().label || 'Image preview'}
        style={{ 'touch-action': 'none' }}
        onClick={(e) => { if (e.target === e.currentTarget) props.onClose() }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onWheel={onWheel}
      >
        <div class="lb-topbar" onClick={e => e.stopPropagation()}>
          <div class="lb-meta">
            <span class="lb-title">{cur().label}</span>
            <Show when={hasMultiple()}>
              <span class="lb-counter">{index() + 1} / {props.images.length}</span>
            </Show>
          </div>
          <div class="lb-actions">
            <Show when={scale() > 1.05}>
              <button type="button" class="lb-btn" onClick={reset} title="Reset zoom">
                {scale().toFixed(1)}x
              </button>
            </Show>
            <Show when={!cur().src.startsWith('data:')}>
              <a
                class="lb-btn"
                href={cur().src}
                target="_blank"
                rel="noopener noreferrer"
                title="Open raw image in new tab"
                aria-label="Open raw image in new tab"
              >
                <Icon name="open" size={18}/>
              </a>
            </Show>
            <button
              type="button"
              class="lb-btn lb-close"
              aria-label="Close image"
              onClick={props.onClose}
            >
              <Icon name="close" size={22}/>
            </button>
          </div>
        </div>

        <Show when={hasMultiple()}>
          <button
            type="button"
            class="lb-nav lb-prev"
            aria-label="Previous image"
            onClick={(e) => { e.stopPropagation(); step(-1) }}
          >
            <Icon name="chevron-left" size={26}/>
          </button>
          <button
            type="button"
            class="lb-nav lb-next"
            aria-label="Next image"
            onClick={(e) => { e.stopPropagation(); step(1) }}
          >
            <Icon name="chevron-right" size={26}/>
          </button>
        </Show>

        <img
          class="lb-img"
          src={cur().src}
          alt={cur().label || 'Preview'}
          style={{
            transform: `translate(${tx()}px, ${ty()}px) scale(${scale()})`,
            transition: pinchStartDist || dragStart ? 'none' : 'transform 0.12s ease-out',
          }}
          onDblClick={() => scale() > 1.1 ? reset() : setScale(2.5)}
        />

        <Show when={hasMultiple()}>
          <div class="lb-thumbs" onClick={e => e.stopPropagation()}>
            <For each={props.images}>{(img, i) => (
              <button
                type="button"
                class={`lb-thumb ${i() === index() ? 'active' : ''}`}
                aria-label={`Image ${i() + 1}: ${img.label}`}
                onClick={() => goTo(i())}
              >
                <img src={img.src} alt={img.label} />
              </button>
            )}</For>
          </div>
        </Show>
      </div>
    )}</Show>
  )
}
