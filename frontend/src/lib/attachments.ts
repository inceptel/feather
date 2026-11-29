// Attachment marker extraction, client-side image downscaling, and input history.

const IMG_RE = /\[Attached image: (\/[^\]]+)\]/g
const FILE_RE = /\[Attached file: (\/[^\]]+)\]\s*\(([^)]+)\)/g

function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  for (const re of [/```[\s\S]*?(?:```|$)/g, /`[^`\n]*`/g]) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0
      if (!ranges.some(([s, e]) => start >= s && start < e)) ranges.push([start, start + m[0].length])
    }
  }
  return ranges
}

export function extractAttachments(text: string): {
  cleanText: string
  images: string[]
  files: Array<{ path: string; name: string }>
} {
  const images: string[] = []
  const files: Array<{ path: string; name: string }> = []
  const outside = (ranges: Array<[number, number]>, offset: number) => !ranges.some(([s, e]) => offset >= s && offset < e)

  const imgRanges = codeRanges(text)
  let cleaned = text.replace(IMG_RE, (match, p, offset) => {
    if (!outside(imgRanges, offset)) return match
    images.push(p)
    return ''
  })

  const fileRanges = codeRanges(cleaned)
  cleaned = cleaned.replace(FILE_RE, (match, p, name, offset) => {
    if (!outside(fileRanges, offset)) return match
    files.push({ path: p, name })
    return ''
  }).trim()

  return { cleanText: cleaned, images, files }
}

export function resizeImage(blob: Blob, maxDim = 1600): Promise<Blob> {
  return new Promise((resolve) => {
    const img = new Image()
    const url = URL.createObjectURL(blob)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const { width: w, height: h } = img
      if (w <= maxDim && h <= maxDim) { resolve(blob); return }
      const scale = Math.min(maxDim / w, maxDim / h)
      const c = document.createElement('canvas')
      c.width = Math.round(w * scale)
      c.height = Math.round(h * scale)
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height)
      c.toBlob(b => resolve(b || blob), 'image/png')
    }
    img.onerror = () => { URL.revokeObjectURL(url); resolve(blob) }
    img.src = url
  })
}

const HISTORY_KEY = 'feather3-input-history'
const MAX_HISTORY = 50

export function getInputHistory(): string[] {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') }
  catch { return [] }
}

export function pushInputHistory(text: string): void {
  const clean = text.trim()
  if (!clean) return
  const h = getInputHistory().filter(x => x !== clean)
  h.push(clean)
  if (h.length > MAX_HISTORY) h.splice(0, h.length - MAX_HISTORY)
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)) } catch {}
}
