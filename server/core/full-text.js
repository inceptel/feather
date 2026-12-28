let sqlite
export function loadSqlite() {
  return sqlite ??= openSqlite()
}

async function openSqlite() {
  const orig = process.emitWarning
  process.emitWarning = (w, ...rest) => {
    if (/SQLite is an experimental feature/.test(String(w?.message || w))) return
    return orig.call(process, w, ...rest)
  }
  try { return await import('node:sqlite') } finally { process.emitWarning = orig }
}

export function buildMatchExpr(query) {
  return String(query || '').split(/\s+/).filter(Boolean)
    .map(t => t.split(/[^\p{L}\p{N}_]+/u).filter(Boolean))
    .filter(w => w.length)
    .map(w => `"${w.join(' ').replace(/"/g, '""')}"*`)
    .join(' ')
}

export function splitSnippet(raw) {
  const parts = []
  const re = /\u0001([\s\S]*?)\u0002/g
  let last = 0, m
  while ((m = re.exec(raw))) {
    if (m.index > last) parts.push({ text: raw.slice(last, m.index), match: false })
    parts.push({ text: m[1], match: true })
    last = re.lastIndex
  }
  if (last < raw.length) parts.push({ text: raw.slice(last), match: false })
  return parts.map(p => ({ ...p, text: p.text.replace(/\s+/g, ' ') })).filter(p => p.text)
}
