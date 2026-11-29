const HISTORY_KEY = 'feather3-input-history'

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

export function extractPastedImages(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const pasted: File[] = []
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) pasted.push(new File([f], f.name || `pasted-${Date.now().toString(36)}.png`, { type: f.type || 'image/png' }))
      }
    }
  }
  if (!pasted.length && dt.files?.length) {
    for (const f of Array.from(dt.files)) if (f.type.startsWith('image/')) pasted.push(f)
  }
  return pasted
}
