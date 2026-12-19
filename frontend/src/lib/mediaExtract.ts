import { linkTarget } from './linkTarget.ts'
import { fileUrl } from './path.ts'
import { canonicalToolName, isImageFilePath, toolImagePath, toolOutputDisplay, type ToolOutputImage } from './tools.ts'

export function toolOutputImageSrc(img: ToolOutputImage): string {
  if (img.path) return fileUrl(img.path)
  if (img.data) return `data:${img.mediaType};base64,${img.data}`
  return ''
}

export interface InlineImageItem {
  /** Browser-loadable image src (`/api/file?path=...`, `https://...`, `data:image/...`, `/uploads/...`). */
  src: string
  /** Short human-readable label (usually filename or alt text). */
  label: string
  /** Resolved local path if this image lives on disk. */
  localPath?: string
  /** Optional source badge/caption (e.g. `Read`, `Generated`, `Attached`). */
  caption?: string
  /** Fallback data URI if local file is missing on disk. */
  fallbackSrc?: string
}

const MAX_IMAGES_PER_GROUP = 50
const ALLOWED_WEB_IMG_RE = /^(?:https?:\/\/|\/\/|\/(?:api|uploads|assets|static)\/)/i
const ATTACHED_IMG_RE = /\[Attached image: (\/[^\]]+)\]/g
const MD_IMG_RE = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+(?:\([^)]*\)[^)\s]*)*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g
const MD_LINK_RE = /(?<!!)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+(?:\([^)]*\)[^)\s]*)*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g
const INLINE_CODE_RE = /`([^`\n]+)`/g
const BARE_URL_RE = /(?:file:\/\/(?:localhost)?\/|https?:\/\/)[^\s"'<>)\]]+/gi
const BARE_LOCAL_PATH_RE = /(?:^|[\s([{"'])((?:~\/|\/(?:home|Users|tmp|var|etc|opt|srv|mnt|workspace|app|uploads)\/)[A-Za-z0-9._\/\-+@%]+(?::\d+(?::\d+)?)?)/g

function basename(p: string): string {
  const clean = p.split('?')[0].split('#')[0].replace(/\/+$/, '')
  return clean.split('/').pop() || 'image'
}

function unwrapAngle(raw: string): string {
  const t = raw.trim()
  return t.startsWith('<') && t.endsWith('>') ? t.slice(1, -1).trim() : t
}

function maskFencedCode(text: string): string {
  return text.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, m => ' '.repeat(m.length))
}

function overlaps(ranges: Array<[number, number]>, start: number, end: number): boolean {
  return ranges.some(([s, e]) => start < e && end > s)
}

export function resolveImageItem(
  rawTarget: string,
  opts: { cwd?: string; label?: string; caption?: string; forceImage?: boolean; fallbackSrc?: string } = {},
): InlineImageItem | null {
  const raw = unwrapAngle(String(rawTarget || ''))
  if (!raw) return null
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(raw)) {
    return {
      src: raw,
      label: opts.label?.trim() || 'image',
      ...(opts.caption ? { caption: opts.caption } : {}),
    }
  }
  const res = linkTarget(raw, opts.cwd)
  if (res.kind === 'file') {
    if (res.relative) return null
    if (!opts.forceImage && !isImageFilePath(res.path)) return null
    const label = opts.label?.trim() || basename(res.path)
    return {
      src: fileUrl(res.path),
      label,
      localPath: res.path,
      ...(opts.caption ? { caption: opts.caption } : {}),
      ...(opts.fallbackSrc ? { fallbackSrc: opts.fallbackSrc } : {}),
    }
  }
  if (res.kind === 'web') {
    if (!ALLOWED_WEB_IMG_RE.test(res.href)) return null
    if (!opts.forceImage && !isImageFilePath(res.href)) return null
    const label = opts.label?.trim() || basename(res.href)
    return {
      src: res.href,
      label,
      ...(opts.caption ? { caption: opts.caption } : {}),
      ...(opts.fallbackSrc ? { fallbackSrc: opts.fallbackSrc } : {}),
    }
  }
  return null
}

export function dedupeImages(items: InlineImageItem[]): InlineImageItem[] {
  const seen = new Map<string, InlineImageItem>()
  const out: InlineImageItem[] = []
  for (const item of items) {
    const key = item.localPath || item.src
    const existing = seen.get(key)
    if (existing) {
      if (!existing.fallbackSrc && item.fallbackSrc) existing.fallbackSrc = item.fallbackSrc
      if (!existing.caption && item.caption) existing.caption = item.caption
      continue
    }
    const copy = { ...item }
    seen.set(key, copy)
    out.push(copy)
    if (out.length >= MAX_IMAGES_PER_GROUP) break
  }
  return out
}

export function extractImagesFromText(text: string, cwd?: string): InlineImageItem[] {
  if (!text) return []
  const masked = maskFencedCode(text)
  const matches: Array<{ index: number; item: InlineImageItem }> = []
  const consumed: Array<[number, number]> = []

  const takeRange = (start: number, end: number, item: InlineImageItem | null) => {
    if (!item) return
    consumed.push([start, end])
    matches.push({ index: start, item })
  }

  // 1. Explicit [Attached image: /abs/path]
  ATTACHED_IMG_RE.lastIndex = 0
  for (const m of masked.matchAll(ATTACHED_IMG_RE)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    if (overlaps(consumed, start, end)) continue
    takeRange(start, end, resolveImageItem(m[1], { cwd, caption: 'Attached', forceImage: true }))
  }

  // 2. Markdown images ![alt](target)
  MD_IMG_RE.lastIndex = 0
  for (const m of masked.matchAll(MD_IMG_RE)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    if (overlaps(consumed, start, end)) continue
    takeRange(start, end, resolveImageItem(m[2], { cwd, label: m[1], forceImage: true }))
  }

  // 3. Markdown links [label](target) whose target ends in an image extension
  MD_LINK_RE.lastIndex = 0
  for (const m of masked.matchAll(MD_LINK_RE)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    if (overlaps(consumed, start, end)) continue
    const rawLabel = (m[1] || '').trim()
    const cleanLabel = rawLabel && !/^https?:\/\//i.test(rawLabel) ? rawLabel : undefined
    takeRange(start, end, resolveImageItem(m[2], { cwd, label: cleanLabel, forceImage: false }))
  }

  // 4. Inline code spans containing a single image path/URL: `/path/to/img.png`
  INLINE_CODE_RE.lastIndex = 0
  for (const m of masked.matchAll(INLINE_CODE_RE)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    if (overlaps(consumed, start, end)) continue
    const inner = (m[1] || '').trim()
    if (!inner || /\s/.test(inner)) {
      consumed.push([start, end])
      continue
    }
    const item = resolveImageItem(inner, { cwd, forceImage: false })
    consumed.push([start, end])
    if (item) matches.push({ index: start, item })
  }

  // 5. Bare file:// and http(s):// image URLs
  BARE_URL_RE.lastIndex = 0
  for (const m of masked.matchAll(BARE_URL_RE)) {
    const raw = m[0].replace(/[.,;!?)]+$/, '')
    const start = m.index ?? 0
    const end = start + raw.length
    if (overlaps(consumed, start, end)) continue
    takeRange(start, end, resolveImageItem(raw, { cwd, forceImage: false }))
  }

  // 6. Bare local paths (/home/..., ~/..., /tmp/..., /uploads/...)
  BARE_LOCAL_PATH_RE.lastIndex = 0
  for (const m of masked.matchAll(BARE_LOCAL_PATH_RE)) {
    const raw = m[1].replace(/[.,;!?)]+$/, '')
    const start = (m.index ?? 0) + (m[0].length - m[1].length)
    const end = start + raw.length
    if (overlaps(consumed, start, end)) continue
    takeRange(start, end, resolveImageItem(raw, { cwd, forceImage: false }))
  }

  matches.sort((a, b) => a.index - b.index)
  return dedupeImages(matches.map(x => x.item))
}

function isImageGeneratingTool(rawName: string, inp: Record<string, any> = {}): boolean {
  const name = canonicalToolName(rawName)
  if (name === 'Agent') {
    const typeName = String(inp?.TypeName || inp?.subagent_type || '').toLowerCase()
    const role = String(inp?.Role || '').toLowerCase()
    return /image|photo|illustrat|screenshot|visual|design/.test(`${typeName} ${role}`)
  }
  return /image|screenshot|render|capture|snap|diagram|chart|plot/i.test(String(rawName || ''))
}

export function extractImagesFromToolBlocks(
  blocks: Array<{ type?: string; id?: string; name?: string; input?: Record<string, any> }>,
  resultsById: Map<string, any>,
  cwd?: string,
): InlineImageItem[] {
  const out: InlineImageItem[] = []
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue
    const rawName = block.name || ''
    const inp = block.input || {}
    const canonical = canonicalToolName(rawName)
    const result = block.id ? resultsById.get(block.id) : undefined
    const display = toolOutputDisplay(result)
    const resultSrcs = display.images.map(toolOutputImageSrc).filter(Boolean)
    const imgPath = toolImagePath(rawName, inp, cwd)

    if (imgPath) {
      const item = resolveImageItem(imgPath, {
        cwd,
        caption: canonical === 'Read' ? 'Read' : 'Image',
        forceImage: true,
        fallbackSrc: resultSrcs.length === 1 ? resultSrcs[0] : undefined,
      })
      if (item) out.push(item)
      // If the tool result returned multiple distinct embedded images (e.g. multi-page render), keep them too.
      if (resultSrcs.length > 1) {
        resultSrcs.forEach((uri, idx) => out.push({
          src: uri,
          label: `${basename(imgPath)} (${idx + 1})`,
          caption: canonical,
        }))
      }
    } else if (resultSrcs.length > 0) {
      resultSrcs.forEach((uri, idx) => out.push({
        src: uri,
        label: resultSrcs.length > 1 ? `${canonical} #${idx + 1}` : `${canonical} image`,
        caption: canonical,
      }))
    }

    if (display.text && isImageGeneratingTool(rawName, inp)) {
      const generated = extractImagesFromText(display.text, cwd)
      for (const item of generated) {
        out.push({ ...item, caption: item.caption || 'Generated' })
      }
    }
  }
  return dedupeImages(out)
}

export function excludeImagesByKey(items: InlineImageItem[], exclude: InlineImageItem[]): InlineImageItem[] {
  if (!exclude.length) return items
  const keys = new Set(exclude.map(i => i.localPath || i.src))
  return items.filter(i => !keys.has(i.localPath || i.src))
}
