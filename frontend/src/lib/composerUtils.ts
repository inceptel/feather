const HISTORY_KEY = 'feather3-input-history'
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i
const DATA_IMG_RE = /<img[^>]+src=["'](data:(image\/[a-z0-9.+-]+);base64,([^"']+))["']/i
const SAFE_FILENAME_RE = /^[^\\/\r\n:*?"<>|]{1,120}\.[a-z0-9]{1,10}$/i
const PROSE_CLIPBOARD_TYPES = new Set(['text/plain', 'text/html', 'text/rtf', 'text/uri-list'])

const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/json': 'json',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/rtf': 'rtf',
  'application/gzip': 'gz',
  'application/x-gzip': 'gz',
  'application/x-tar': 'tar',
  'application/octet-stream': 'bin',
  'text/csv': 'csv',
  'text/tab-separated-values': 'tsv',
  'text/calendar': 'ics',
  'text/vcard': 'vcf',
  'text/x-vcard': 'vcf',
  'text/markdown': 'md',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/aac': 'aac',
  'video/quicktime': 'mov',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'image/jpeg': 'jpg',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
}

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

export function extForMime(mime: string): string {
  const clean = mime.toLowerCase().split(';')[0].trim()
  if (MIME_TO_EXT[clean]) return MIME_TO_EXT[clean]
  const sub = (clean.split('/')[1] || '').replace(/^x-/, '').replace(/[^a-z0-9]/g, '')
  if (sub && sub.length <= 10) return sub
  return clean.startsWith('image/') ? 'png' : 'bin'
}

function normalizePastedFile(file: File, fallbackMime = ''): File {
  const rawType = (file.type || fallbackMime || '').trim()
  const isImg = rawType.startsWith('image/') || isImageFile(file)
  const type = rawType || (isImg ? 'image/png' : 'application/octet-stream')
  const name = file.name?.trim() || `pasted-${Date.now().toString(36)}.${extForMime(type)}`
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

export function extractPastedFiles(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const pasted: File[] = []
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue
      const f = item.getAsFile()
      if (!f) continue
      pasted.push(normalizePastedFile(f, item.type))
    }
  }
  if (!pasted.length && dt.files?.length) {
    for (const f of Array.from(dt.files)) {
      pasted.push(normalizePastedFile(f))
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

export function extractPastedImages(dt: DataTransfer | null): File[] {
  return extractPastedFiles(dt).filter(isImageFile)
}

export interface ClipboardReadResult {
  files: File[]
  text: string
  error: string | null
}

function stripWebPrefix(type: string): string {
  return type.startsWith('web ') ? type.slice(4).trim() : type.trim()
}

function pickClipboardFileType(types: readonly string[], imagesOnly: boolean): { rawType: string; mime: string } | null {
  const normalized = types.map(rawType => ({ rawType, mime: stripWebPrefix(rawType).toLowerCase() }))
  if (!imagesOnly) {
    const nonImageFiles = normalized.filter(({ mime }) => mime && !mime.startsWith('image/') && !PROSE_CLIPBOARD_TYPES.has(mime))
    const pdf = nonImageFiles.find(({ mime }) => mime === 'application/pdf')
    if (pdf) return pdf
    if (nonImageFiles.length) return nonImageFiles[0]
  }
  const imgTypes = normalized.filter(({ mime }) => mime.startsWith('image/'))
  return imgTypes.find(({ mime }) => mime === 'image/png')
    || imgTypes.find(({ mime }) => mime === 'image/jpeg')
    || imgTypes.find(({ mime }) => mime === 'image/webp')
    || imgTypes[0]
    || null
}

// Async Clipboard API reader for iOS Safari / iOS PWA where <input>/<textarea> often blocks file/image paste.
export async function readClipboardMedia(
  clip: Clipboard | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined,
  opts?: { imagesOnly?: boolean },
): Promise<ClipboardReadResult> {
  if (!clip) return { files: [], text: '', error: 'Clipboard API unavailable in this browser' }
  const imagesOnly = Boolean(opts?.imagesOnly)
  const files: File[] = []
  let text = ''
  try {
    if (typeof clip.read === 'function') {
      const items = await clip.read()
      for (const item of items) {
        const picked = pickClipboardFileType(item.types, imagesOnly)
        if (picked) {
          const blob = await item.getType(picked.rawType)
          let filename = ''
          if (item.types.includes('text/plain')) {
            try {
              const maybeName = (await (await item.getType('text/plain')).text()).trim()
              if (SAFE_FILENAME_RE.test(maybeName)) filename = maybeName
            } catch { /* ignore companion text errors */ }
          }
          const mime = stripWebPrefix(blob.type || '') || picked.mime || 'application/octet-stream'
          const name = filename || `pasted-${Date.now().toString(36)}.${extForMime(mime)}`
          files.push(new File([blob], name, { type: mime }))
          continue
        }
        if (!imagesOnly && !text && item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain')
          text = await blob.text()
        }
      }
      if (files.length || text) return { files, text, error: null }
      return { files: [], text: '', error: imagesOnly ? 'No image found in clipboard' : 'Clipboard is empty or has no file/text' }
    }
    if (!imagesOnly && typeof clip.readText === 'function') {
      text = await clip.readText()
      return { files: [], text, error: text ? null : 'Clipboard is empty' }
    }
    return { files: [], text: '', error: 'Clipboard read is not supported here — use Photo / File instead' }
  } catch (err: any) {
    const msg = err?.name === 'NotAllowedError'
      ? 'Clipboard permission denied — tap Allow Paste or pick a file'
      : (err?.message || 'Could not read clipboard')
    return { files: [], text: '', error: msg }
  }
}
