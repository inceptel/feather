/// <reference types="vite/client" />
import { createEffect, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { ChevronDown, ChevronUp, Minus, Plus } from 'lucide-solid'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { fileUrl } from '../lib/path'
import { Round } from './controls'
import { resourceFor, type Resource } from './workspace'

GlobalWorkerOptions.workerSrc = worker
type Page = Awaited<ReturnType<PDFDocumentProxy['getPage']>>
type Link = { rect: number[]; url?: string; dest?: unknown; title: string }

function PdfPage(props: {
  doc: PDFDocumentProxy; index: number; near: boolean; ratio: number
  width: number; click: (link: Link) => void
}) {
  const [aspect, setAspect] = createSignal(props.ratio)
  const [error, setError] = createSignal(false)
  const [links, setLinks] = createSignal<Link[]>([])
  let host!: HTMLDivElement
  createEffect(() => {
    const width = props.width
    if (!props.near || !width) return
    let cancelled = false
    let job: ReturnType<Page['render']> | undefined
    const canvas = document.createElement('canvas')
    async function draw() {
      const page = await props.doc.getPage(props.index)
      if (cancelled) return
      const size = page.getViewport({ scale: 1 })
      const ratio = size.height / size.width
      setAspect(ratio)
      // A handful of screen-sized canvases instead of a whole document in RAM.
      const pixels = Math.min(width * Math.min(devicePixelRatio, 2.5), 2304, Math.sqrt(3_200_000 / ratio))
      const view = page.getViewport({ scale: pixels / size.width })
      canvas.width = Math.ceil(view.width)
      canvas.height = Math.ceil(view.height)
      job = page.render({ canvas, viewport: view })
      await job.promise
      if (cancelled) return
      host.replaceChildren(canvas)
      setError(false)
      const annotations = await page.getAnnotations({ intent: 'display' })
      if (cancelled) return
      setLinks(annotations.flatMap(a => {
        if (a.subtype !== 'Link' || !a.rect || !(a.url || a.unsafeUrl || a.dest)) return []
        const [x,y] = view.convertToViewportPoint(a.rect[0],a.rect[1])
        const [x2,y2] = view.convertToViewportPoint(a.rect[2],a.rect[3])
        return [{ url: a.url || a.unsafeUrl, dest: a.dest, title: a.contentsObj?.str || a.url || 'Go to reference',
          rect: [Math.min(x,x2)/view.width, Math.min(y,y2)/view.height, Math.abs(x-x2)/view.width, Math.abs(y-y2)/view.height] }]
      }))
      page.cleanup()
    }
    void draw().catch(e => {
      if (!cancelled) { console.warn('[pdf] page unavailable', e); setError(true) }
    })
    onCleanup(() => {
      cancelled = true
      job?.cancel()
      canvas.remove()
      canvas.width = canvas.height = 0
      setLinks([])
    })
  })
  return <section class="pdf-page" data-pdf-page={props.index} aria-label={'Page ' + props.index}
    style={{ 'aspect-ratio': '1 / ' + aspect() }}>
    <div ref={host} />
    <Show when={error()}><span>Couldn’t render page {props.index}</span></Show>
    <For each={links()}>{link =>
      <button class="pdf-link" aria-label={link.title} onClick={() => props.click(link)} style={{
        left: link.rect[0]*100 + '%', top: link.rect[1]*100 + '%',
        width: link.rect[2]*100 + '%', height: link.rect[3]*100 + '%',
      }}/>
    }</For>
  </section>
}

export default function Pdf(props: {
  path: string; initial: number; save: (page: number) => void; open: (r: Resource) => void
}) {
  const [doc, setDoc] = createSignal<PDFDocumentProxy>()
  const [count, setCount] = createSignal(0)
  const [ratio, setRatio] = createSignal(1.414)
  const [zoom, setZoom] = createSignal(1)
  const [near, setNear] = createSignal(new Set<number>())
  const [page, setPage] = createSignal(1)
  const [width, setWidth] = createSignal(0)
  const [error, setError] = createSignal('')
  let scroller!: HTMLDivElement
  let pages: HTMLElement[] = []
  // A pixel scroll offset points to a different page after rotation. Remember
  // the top of the reading window relative to the selected page, and its
  // horizontal center. Reuse those coordinates through zoom and resize.
  let x = 0.5, y = 0
  let placedTop = 0, placedLeft = 0
  const topInset = () => scroller.closest('.viewer-full') ? pages[0]?.offsetTop || 0 : 0
  function place() {
    const row = pages[page()-1]
    if (!row?.offsetHeight || !scroller.clientWidth) return
    const offset = Math.max(-scroller.clientHeight * 0.39, y * row.offsetHeight)
    scroller.scrollTop = row.offsetTop - topInset() + offset
    scroller.scrollLeft = x * row.offsetWidth - scroller.clientWidth / 2
    placedTop = scroller.scrollTop
    placedLeft = scroller.scrollLeft
  }
  function jump(index: number, remember = true) {
    const target = Math.max(1, Math.min(count(), Math.floor(index) || 1))
    if (!pages[target-1]) return
    y = 0
    setPage(target)
    place()
    // Closing a standalone app doesn't necessarily unmount the component.
    // The following scroll event sees the new page as already selected.
    if (remember) props.save(target)
  }
  function changeZoom(amount: number) {
    const before = zoom(), target = Math.min(3, Math.max(1, before+amount))
    if (before === target) return
    setZoom(target)
    place()
  }
  async function follow(link: Link) {
    const pdf = doc()
    if (!pdf) return
    if (link.url) {
      const r = resourceFor(link.url, link.title, props.path.slice(0, props.path.lastIndexOf('/')))
      if (r) props.open(r)
    } else {
      try {
        const to = typeof link.dest === 'string' ? await pdf.getDestination(link.dest) : link.dest
        if (Array.isArray(to)) jump(1 + (typeof to[0] === 'number' ? to[0] : await pdf.getPageIndex(to[0])))
      } catch (e) { console.warn('[pdf] invalid reference', e) }
    }
  }
  onMount(() => {
    const task = getDocument({ url: fileUrl(props.path), useSystemFonts: true, useWasm: false })
    let stopped = false, frame = 0
    const resize = new ResizeObserver(() => {
      if (!scroller.clientWidth) return
      setWidth(scroller.clientWidth)
      place()
    })
    const observer = new IntersectionObserver(records => {
      const visible = new Set(near())
      for (const entry of records) {
        const index = Number((entry.target as HTMLElement).dataset.pdfPage)
        if (entry.isIntersecting) visible.add(index)
        else visible.delete(index)
      }
      setNear(visible)
    }, { root: scroller, rootMargin: '70% 0px' })
    resize.observe(scroller)
    void task.promise.then(async pdf => {
      if (stopped) return
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 })
      if (stopped) return
      setRatio(first.height/first.width)
      setCount(pdf.numPages)
      setDoc(pdf)
      pages = Array.from(scroller.querySelectorAll<HTMLElement>('.pdf-page'))
      jump(props.initial, false)
      if (pages.length) resize.observe(pages[0].parentElement!)
      for (const p of pages) observer.observe(p)
    }).catch(e => {
      if (stopped) return
      console.warn('[pdf] load failed', e)
      setError('Couldn’t display this PDF. Use Download to open the original.')
    })
    function moved() {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!pages.length || width() !== scroller.clientWidth) return
        // A programmatic jump can be clamped near the last page. Do not
        // reinterpret that scroll event as a request for a different page.
        if (placedTop === scroller.scrollTop && placedLeft === scroller.scrollLeft) return
        placedTop = scroller.scrollTop
        placedLeft = scroller.scrollLeft
        const edge = scroller.scrollTop + scroller.clientHeight * 0.4
        let n = page()
        while (n < pages.length && pages[n].offsetTop <= edge) n++
        while (n > 1 && pages[n-1].offsetTop > edge) n--
        const row = pages[n-1]
        if (!row.offsetHeight || !row.offsetWidth) return
        x = (scroller.scrollLeft + scroller.clientWidth / 2) / row.offsetWidth
        y = (scroller.scrollTop + topInset() - row.offsetTop) / row.offsetHeight
        if (page() !== n) { setPage(n); props.save(n) }
      })
    }
    scroller.addEventListener('scroll', moved)
    onCleanup(() => {
      stopped = true
      if (doc()) props.save(page())
      observer.disconnect()
      resize.disconnect()
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', moved)
      void task.destroy().catch(e => console.warn('[pdf] cleanup', e))
    })
  })
  return <div class="pdf">
    <Show when={doc()}>
      <div class="pdf-controls">
        <Round label="Previous page" press={() => jump(page()-1)} disabled={page() <= 1}><ChevronUp size={19}/></Round>
        <span><input aria-label="Page number" type="number" inputmode="numeric" min="1" max={count()} value={page()}
          onChange={e => { jump(Number(e.currentTarget.value)); e.currentTarget.value = String(page()) }}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}/> / {count()}</span>
        <Round label="Next page" press={() => jump(page()+1)} disabled={page() >= count()}><ChevronDown size={19}/></Round>
        <Round label="Zoom out" press={() => changeZoom(-.5)} disabled={zoom() <= 1}><Minus size={18}/></Round>
        <button onClick={() => changeZoom(1-zoom())} aria-label="Fit to width">{zoom()*100}%</button>
        <Round label="Zoom in" press={() => changeZoom(.5)} disabled={zoom() === 3}><Plus size={18}/></Round>
      </div>
    </Show>
    <div class="scroll pdf-scroll" ref={scroller}>
      <Show when={doc()} fallback={<p class="caption" role="status">{error() || 'Opening PDF…'}</p>}>{pdf =>
        <div class="pdf-stack" style={{ width: zoom()*100 + '%' }}>
          <For each={Array.from({ length: count() }, (_,i) => i+1)}>{i =>
            <PdfPage doc={pdf()} index={i} near={near().has(i)} ratio={ratio()} width={width()*zoom()} click={link => void follow(link)} />
          }</For>
        </div>
      }</Show>
    </div>
  </div>
}
