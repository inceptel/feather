import { fileResource, resourceFor, resourceKey, type Resource } from './workspace'

// Markdown has already been sanitized and classified by the shared renderer.
// Preserve its line and fragment metadata and resolve relative names in context.
export function fromElement(el: HTMLElement, cwd: string): Resource | null {
  const d = el.dataset
  if (d.attachment) return fileResource(d.attachment, d.title)
  if (d.localFile) {
    const r = d.localRelative ? resourceFor(d.localFile, el.textContent || '', cwd)
      : fileResource(d.localFile, el.textContent || '')
    if (r?.kind === 'file') return { ...r, fragment: d.localFragment, line: Number(d.localLine) || undefined }
  }
  if (d.localSrc) return fileResource(d.localSrc, (el as HTMLImageElement).alt)
  return resourceFor(el.getAttribute('href') || el.getAttribute('src') || '', el.textContent || '', cwd)
}

export function linkClick(e: MouseEvent, cwd: string, open: (r: Resource) => void) {
  if (e.defaultPrevented || e.button !== 0 || !(e.target instanceof Element)) return
  const el = e.target.closest<HTMLElement>('a, [data-attachment]') || e.target.closest<HTMLElement>('.markdown img')
  if (!el || el.hasAttribute('download') || el.dataset.anchorHash || el.getAttribute('href')?.startsWith('#')) return
  const item = fromElement(el, cwd)
  if (!item) return
  e.preventDefault()
  e.stopPropagation()
  open(item)
}

export function linksOnScreen(root: HTMLElement, cwd: string) {
  const result = new Map<string, Resource>()
  const elements = root.querySelectorAll<HTMLElement>('.msg-assistant .markdown a, .msg-user .markdown a, [data-attachment], .markdown img')
  for (const el of Array.from(elements).reverse()) {
    if (el.closest('.tool-body,.agent-notice')) continue
    const r = fromElement(el, cwd)
    if (r && !result.has(resourceKey(r))) result.set(resourceKey(r), r)
  }
  return [...result.values()]
}
