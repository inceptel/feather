import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { fileUrl, fileKind, pageUrl } from '../lib/path'
import { highlightSource, renderMarkdown } from '../lib/markdown'
import { addHeadingIds } from '../lib/linkTarget'
import { Empty } from './controls'
import { linkClick } from './links'
import { Report } from './Report'
import { preservePosition } from './preservePosition'
import { type Child, type Resource, resourceFor } from './workspace'

export type ReaderProps = { tab: Child; save: (n: number) => void; open: (r: Resource) => void; download?: (path: string) => void }

export function Document(props: ReaderProps) {
  const path = props.tab.target
  const kind = fileKind(path)
  const cwd = path.slice(0,path.lastIndexOf('/')) || '/'
  const [text, setText] = createSignal<string>()
  const [error, setError] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [wrap, setWrap] = createSignal(true)
  let body: HTMLDivElement | undefined
  let remember: number | undefined
  const ac = new AbortController()

  async function load() {
    setBusy(true)
    try {
      const url = kind === 'html' ? pageUrl(path) : fileUrl(path)
      const res = await fetch(url, { signal: ac.signal, cache: 'no-store' })
      if (!res.ok) throw new Error(res.status === 404 ? 'File not found' : 'This file couldn’t be opened')
      const cap = (kind === 'html' ? 12 : 3) * 1024 * 1024
      if (Number(res.headers.get('Content-Length')) > cap) {
        await res.body?.cancel()
        throw new Error('Large file. Use Download to view the original.')
      }
      const data = await res.text()
      if (data.includes('\0') || data.length > cap) throw new Error('Use Download to view this file.')
      setText(data)
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof Error ? e.message : 'Couldn’t load file')
    } finally { setBusy(false) }
  }
  function clicked(e: MouseEvent) {
    if (!(e.target instanceof Element)) return
    const hash = e.target.closest('a')?.getAttribute('data-anchor-hash')
    if (hash) { e.preventDefault(); body?.querySelector('#' + CSS.escape(hash))?.scrollIntoView(); return }
    linkClick(e, cwd, props.open, props.download)
  }
  onMount(() => {
    void load()
    preservePosition(() => {
      clearTimeout(remember)
      if (body?.isConnected) props.save(body.scrollTop)
    })
    onCleanup(() => ac.abort())
  })
  createEffect(() => {
    if (text() === undefined || kind === 'html') return
    queueMicrotask(() => {
      if (!body?.isConnected) return
      addHeadingIds(body)
      for (const img of body.querySelectorAll('img')) {
        const src = img.getAttribute('src') || ''
        if (!src || img.dataset.localSrc || !/^(?:\.\.?\/|[^/:]+(?:\/|$))/.test(src)) continue
        const local = resourceFor(src, img.alt, cwd)
        if (local?.kind === 'file') { img.dataset.localSrc = local.target; img.src = fileUrl(local.target) }
      }
      const { fragment, line, position } = props.tab
      if (position) body.scrollTop = position
      else if (line && kind === 'text') {
        const pre = body.querySelector('pre')!
        setWrap(false)
        body.scrollTop = parseFloat(getComputedStyle(pre).lineHeight) * Math.max(0, line-3)
      } else if (fragment) body.querySelector('#' + CSS.escape(fragment))?.scrollIntoView()
    })
  })

  return <>
    <Show when={error()}><Empty title={error()}/></Show>
    <Show when={busy() && text() === undefined}><p class="caption">Opening file…</p></Show>
    <Show when={text() !== undefined}>
      <Show when={kind === 'html'} fallback={<>
        <Show when={kind === 'text'}>
          <button class="wrap-btn" aria-pressed={wrap()} onClick={() => setWrap(v => !v)}>{wrap() ? 'Wrapped lines' : 'Wrap lines'}</button>
        </Show>
        <div class="scroll document" classList={{ wrap: wrap() }} ref={body} onClick={clicked}
          onScroll={() => {
            clearTimeout(remember)
            const position = body!.scrollTop
            remember = window.setTimeout(() => props.save(position), 180)
          }}>
          <Show when={kind === 'md'} fallback={
            <pre innerHTML={highlightSource(text()!, path.split('.').pop() || '')} />
          }>
            <div class="markdown" innerHTML={renderMarkdown(text()!)} />
          </Show>
        </div>
      </>}>
        <Report path={path} html={text()!} initial={props.tab.position || 0}
          fragment={props.tab.fragment} open={props.open} save={props.save} download={props.download} />
      </Show>
    </Show>
  </>
}
