const HISTORY_KEY = 'feather3-input-history'
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i
const DATA_IMG_RE = /<img[^>]+src=["'](data:(image\/[a-z0-9.+-]+);base64,([^"']+))["']/i

export function getInputHistory(): string[] {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') } catch { return [] }
}

export function pushInputHistory(text: string) {
  const clean = text.trim()
  if (!clean) return
  const h = getInputHistory().filter(x => x !== clean)
  h.push(clean)
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-50))) } catch { /* quota */ }
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function extForMime(mime: string): string {
  const sub = (mime.split('/')[1] || 'png').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (sub === 'jpeg') return 'jpg'
  return sub || 'png'
}

function normalizeImageFile(file: File, fallbackMime = 'image/png'): File {
  const type = file.type && file.type.startsWith('image/') ? file.type : fallbackMime
  const name = file.name || `pasted-${Date.now().toString(36)}.${extForMime(type)}`
  if (file.name === name && file.type === type) return file
  return new File([file], name, { type })
}

export function isImageFile(file: Pick<File, 'type' | 'name'> | null | undefined): boolean {
  if (!file) return false
  if (file.type && file.type.startsWith('image/')) return true
  return Boolean(file.name && IMAGE_EXT_RE.test(file.name))
}

function decodeHtmlDataImage(html: string): File | null {
  const m = DATA_IMG_RE.exec(html)
  if (!m) return null
  try {
    const mime = m[2].toLowerCase()
    const bin = atob(m[3].replace(/\s+/g, ''))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new File([bytes], `pasted-${Date.now().toString(36)}.${extForMime(mime)}`, { type: mime })
  } catch (err) {
    console.warn('[paste] failed to decode inline HTML image:', err)
    return null
  }
}

export function extractPastedImages(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const pasted: File[] = []
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue
      const f = item.getAsFile()
      if (!f) continue
      if (item.type.startsWith('image/') || isImageFile(f)) {
        pasted.push(normalizeImageFile(f, item.type.startsWith('image/') ? item.type : 'image/png'))
      }
    }
  }
  if (!pasted.length && dt.files?.length) {
    for (const f of Array.from(dt.files)) {
      if (isImageFile(f)) pasted.push(normalizeImageFile(f))
    }
  }
  if (!pasted.length && typeof dt.getData === 'function') {
    const html = dt.getData('text/html')
    if (html) {
      const decoded = decodeHtmlDataImage(html)
      if (decoded) pasted.push(decoded)
    }
  }
  return pasted
}

export interface ClipboardReadResult {
  files: File[]
  text: string
  error: string | null
}

// Async Clipboard API reader for iOS Safari / iOS PWA where <input>/<textarea> often blocks image paste.
export async function readClipboardMedia(clip: Clipboard | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined): Promise<ClipboardReadResult> {
  if (!clip) return { files: [], text: '', error: 'Clipboard API unavailable in this browser' }
  const files: File[] = []
  let text = ''
  try {
    if (typeof clip.read === 'function') {
      const items = await clip.read()
      for (const item of items) {
        const imgTypes = item.types.filter(t => t.startsWith('image/'))
        const preferred = imgTypes.find(t => t === 'image/png') || imgTypes.find(t => t === 'image/jpeg') || imgTypes[0]
        if (preferred) {
          const blob = await item.getType(preferred)
          files.push(new File([blob], `pasted-${Date.now().toString(36)}.${extForMime(preferred)}`, { type: preferred }))
          continue
        }
        if (!text && item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain')
          text = await blob.text()
        }
      }
      if (files.length || text) return { files, text, error: null }
      return { files: [], text: '', error: 'Clipboard is empty or has no image/text' }
    }
    if (typeof clip.readText === 'function') {
      text = await clip.readText()
      return { files: [], text, error: text ? null : 'Clipboard is empty' }
    }
    return { files: [], text: '', error: 'Clipboard read is not supported here — use Photo / File instead' }
  } catch (err: any) {
    const msg = err?.name === 'NotAllowedError'
      ? 'Clipboard permission denied — tap Allow Paste or pick a photo'
      : (err?.message || 'Could not read clipboard')
    return { files: [], text: '', error: msg }
  }
}
