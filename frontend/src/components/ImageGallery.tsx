import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import { Icon } from './Icon'
import type { InlineImageItem } from '../lib/mediaExtract'

export function ImageGallery(props: {
  images: InlineImageItem[]
  collapsed?: boolean
  onToggleCollapsed?: (collapsed: boolean) => void
  onOpenLightbox: (images: InlineImageItem[], index: number) => void
  sourceLabel?: string
}) {
  const [localCollapsed, setLocalCollapsed] = createSignal(Boolean(props.collapsed))
  const [viewMode, setViewMode] = createSignal<'carousel' | 'grid'>('carousel')
  const [index, setIndex] = createSignal(0)
  const [failedSrcs, setFailedSrcs] = createSignal<Set<string>>(new Set())
  const [fallbackUsed, setFallbackUsed] = createSignal<Set<string>>(new Set())
  let thumbsRef: HTMLDivElement | undefined
  let thumbRefs: Array<HTMLButtonElement | undefined> = []
  let touchStart: { x: number; y: number } | null = null

  createEffect(() => {
    if (props.collapsed !== undefined) setLocalCollapsed(props.collapsed)
  })

  const validImages = createMemo<InlineImageItem[]>(() => {
    const failed = failedSrcs()
    return props.images.filter(img => !failed.has(img.src))
  }, [], {
    // Tool results can change elsewhere in the chat. Keep existing thumbnail
    // and grid nodes when this particular gallery still has the same images.
    equals: (prev, next) => prev.length === next.length && prev.every((a, i) => {
      const b = next[i]
      return a.src === b.src && a.fallbackSrc === b.fallbackSrc && a.localPath === b.localPath &&
        a.label === b.label && a.caption === b.caption
    }),
  })

  const activeIndex = createMemo(() => {
    const len = validImages().length
    if (len === 0) return 0
    return Math.min(index(), len - 1)
  })

  const active = createMemo(() => validImages()[activeIndex()])
  const isCarousel = createMemo(() => validImages().length > 1)

  // Scroll only the horizontal thumbnail strip itself — never call scrollIntoView(),
  // which hijacks the ancestor chat scroll container whenever messages update.
  function scrollThumbIntoStrip(i: number) {
    const strip = thumbsRef
    const btn = thumbRefs[i]
    if (!strip || !btn) return
    const left = btn.offsetLeft
    const right = left + btn.offsetWidth
    const viewLeft = strip.scrollLeft
    const viewRight = viewLeft + strip.clientWidth
    if (left < viewLeft) strip.scrollTo({ left: Math.max(0, left - 6), behavior: 'smooth' })
    else if (right > viewRight) strip.scrollTo({ left: right - strip.clientWidth + 6, behavior: 'smooth' })
  }

  function resolvedSrc(item: InlineImageItem): string {
    return item.fallbackSrc && fallbackUsed().has(item.src) ? item.fallbackSrc : item.src
  }

  function handlePrimaryError(item: InlineImageItem) {
    if (item.fallbackSrc) {
      setFallbackUsed(prev => {
        if (prev.has(item.src)) return prev
        const next = new Set(prev)
        next.add(item.src)
        return next
      })
      return
    }
    markFailed(item)
  }

  function markFailed(item: InlineImageItem) {
    setFailedSrcs(prev => {
      if (prev.has(item.src)) return prev
      const next = new Set(prev)
      next.add(item.src)
      return next
    })
  }

  function GalleryImg(imgProps: {
    item: InlineImageItem | undefined
    class?: string
    alt?: string
    lazy?: boolean
    onClick?: () => void
  }) {
    const useFallback = () => {
      const it = imgProps.item
      return Boolean(it?.fallbackSrc && fallbackUsed().has(it.src))
    }
    return (
      <Show
        when={useFallback()}
        fallback={
          <img
            class={imgProps.class}
            src={imgProps.item?.src || ''}
            alt={imgProps.alt ?? imgProps.item?.label ?? ''}
            loading={imgProps.lazy ? 'lazy' : undefined}
            onClick={imgProps.onClick}
            onError={() => { const it = imgProps.item; if (it) handlePrimaryError(it) }}
          />
        }
      >
        <img
          class={imgProps.class}
          src={imgProps.item?.fallbackSrc || ''}
          alt={imgProps.alt ?? imgProps.item?.label ?? ''}
          loading={imgProps.lazy ? 'lazy' : undefined}
          onClick={imgProps.onClick}
          onError={() => { const it = imgProps.item; if (it) markFailed(it) }}
        />
      </Show>
    )
  }

  function toggleCollapsed() {
    const next = !localCollapsed()
    setLocalCollapsed(next)
    props.onToggleCollapsed?.(next)
  }

  function selectSlide(nextIndex: number) {
    setIndex(nextIndex)
    queueMicrotask(() => scrollThumbIntoStrip(nextIndex))
  }

  function step(delta: number) {
    const len = validImages().length
    if (len < 2) return
    selectSlide((activeIndex() + delta + len) % len)
  }

  function openFullscreen(atIndex?: number) {
    const list = validImages().map(item => ({ ...item, src: resolvedSrc(item) }))
    if (!list.length) return
    props.onOpenLightbox(list, atIndex ?? activeIndex())
  }

  function onTouchStart(e: TouchEvent) {
    if (!isCarousel() || e.touches.length !== 1) return
    touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }

  function onTouchEnd(e: TouchEvent) {
    if (!touchStart || !isCarousel() || e.changedTouches.length !== 1) {
      touchStart = null
      return
    }
    const dx = e.changedTouches[0].clientX - touchStart.x
    const dy = e.changedTouches[0].clientY - touchStart.y
    touchStart = null
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      step(dx < 0 ? 1 : -1)
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (isCarousel() && e.key === 'ArrowLeft') { e.preventDefault(); step(-1) }
    else if (isCarousel() && e.key === 'ArrowRight') { e.preventDefault(); step(1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFullscreen() }
  }

  const badgeText = () => props.sourceLabel || active()?.caption || ''

  return (
    <Show when={active()}>
      <div
        class={`img-gal ${localCollapsed() ? 'is-collapsed' : 'is-open'} ${isCarousel() ? 'is-carousel' : 'is-single'}`}
        data-testid="image-gallery"
        data-image-files={JSON.stringify(validImages().filter(i => i.localPath).map(i => [i.localPath, i.label]))}
      >
        <div class="img-gal-bar">
          <button
            type="button"
            class="img-gal-toggle"
            aria-expanded={!localCollapsed()}
            aria-label={localCollapsed() ? 'Expand image gallery' : 'Collapse image gallery'}
            onClick={toggleCollapsed}
          >
            <Icon name={localCollapsed() ? 'chevron-right' : 'chevron-down'} size={14} class="img-gal-chev"/>
            <Show when={localCollapsed()} fallback={
              <svg class="img-gal-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <rect x="1.75" y="2.5" width="12.5" height="11" rx="2" />
                <circle cx="5.5" cy="6" r="1.1" fill="currentColor" stroke="none" />
                <path d="M2.5 11.5l3.2-3.2 2.4 2.4 2.1-2.1 3.3 2.9" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            }>
              <GalleryImg class="img-gal-mini-thumb" item={active()} alt="" />
            </Show>
            <span class="img-gal-title">
              {isCarousel() ? `${validImages().length} images` : active()?.label || ''}
            </span>
            <Show when={isCarousel()}>
              <span class="img-gal-counter">{activeIndex() + 1} / {validImages().length}</span>
            </Show>
            <Show when={badgeText()}>
              <span class="img-gal-badge">{badgeText()}</span>
            </Show>
          </button>
          <Show when={isCarousel() && !localCollapsed()}>
            <button
              type="button"
              class={`img-gal-fs-btn ${viewMode() === 'grid' ? 'active' : ''}`}
              title={viewMode() === 'grid' ? 'Switch to carousel' : 'Compare in grid'}
              aria-label={viewMode() === 'grid' ? 'Switch to carousel view' : 'Switch to grid view'}
              aria-pressed={viewMode() === 'grid'}
              onClick={() => setViewMode(m => m === 'grid' ? 'carousel' : 'grid')}
            >
              <Icon name={viewMode() === 'grid' ? 'carousel' : 'grid'} size={15}/>
            </button>
          </Show>
          <button
            type="button"
            class="img-gal-fs-btn"
            title="Fullscreen"
            aria-label="Open fullscreen"
            onClick={() => openFullscreen()}
          >
            <Icon name="expand" size={14}/>
          </button>
        </div>

        <Show when={!localCollapsed()}>
          <Show
            when={isCarousel() && viewMode() === 'grid'}
            fallback={
              <>
                <div
                  class="img-gal-stage"
                  tabIndex={0}
                  role="region"
                  aria-label={isCarousel() ? `Image carousel, slide ${activeIndex() + 1} of ${validImages().length}` : active()?.label || 'Image'}
                  onTouchStart={onTouchStart}
                  onTouchEnd={onTouchEnd}
                  onKeyDown={onKeyDown}
                >
                  <GalleryImg
                    class="img-gal-img"
                    item={active()}
                    lazy
                    onClick={() => openFullscreen()}
                  />
                  <Show when={isCarousel()}>
                    <button
                      type="button"
                      class="img-gal-nav img-gal-prev"
                      aria-label="Previous image"
                      onClick={(e) => { e.stopPropagation(); step(-1) }}
                    >
                      <Icon name="chevron-left" size={20}/>
                    </button>
                    <button
                      type="button"
                      class="img-gal-nav img-gal-next"
                      aria-label="Next image"
                      onClick={(e) => { e.stopPropagation(); step(1) }}
                    >
                      <Icon name="chevron-right" size={20}/>
                    </button>
                  </Show>
                </div>

                <Show when={isCarousel()}>
                  <div class="img-gal-footer">
                    <div class="img-gal-caption" title={active()?.localPath || active()?.label || ''}>
                      {active()?.label || ''}
                    </div>
                    <div ref={thumbsRef} class="img-gal-thumbs" role="tablist" aria-label="Image slides">
                      <For each={validImages()}>{(img, i) => (
                        <button
                          ref={(el) => { thumbRefs[i()] = el }}
                          type="button"
                          role="tab"
                          aria-selected={i() === activeIndex()}
                          aria-label={`View image ${i() + 1}: ${img.label}`}
                          class={`img-gal-thumb ${i() === activeIndex() ? 'active' : ''}`}
                          onClick={() => selectSlide(i())}
                        >
                          <GalleryImg item={img} lazy />
                        </button>
                      )}</For>
                    </div>
                  </div>
                </Show>
              </>
            }
          >
            <div class="img-gal-grid" data-testid="image-gallery-grid">
              <For each={validImages()}>{(img, i) => (
                <button
                  type="button"
                  class="img-gal-grid-cell"
                  aria-label={`Open ${img.label} fullscreen`}
                  onClick={() => { setIndex(i()); openFullscreen(i()) }}
                >
                  <GalleryImg item={img} lazy />
                  <span class="img-gal-grid-cap">{img.label}</span>
                </button>
              )}</For>
            </div>
          </Show>
        </Show>
      </div>
    </Show>
  )
}
