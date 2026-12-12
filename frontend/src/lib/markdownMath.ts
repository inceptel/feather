import katex, { type KatexOptions } from 'katex'

export interface InlineMathMatch {
  raw: string
  text: string
  displayMode: boolean
}

const DISALLOWED_BEFORE_OPEN = /[A-Za-z0-9$\\]/
const DISALLOWED_AFTER_OPEN = /[\s$]/
const DISALLOWED_BEFORE_CLOSE = /[~–—(]/
const VALID_AFTER_CLOSE = /^$|[\s)\]}"'”’»）\]】」.,;:!?。，；：！？\-–—/*_<>^%]/
const BLOCK_MATH_RE = /^\$\$[ \t]*\r?\n((?:\\[\s\S]|[^\\])+?)\r?\n\$\$[ \t]*(?:\r?\n|$)/

function isEscapedAt(str: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && str[i] === '\\'; i--) slashes++
  return slashes % 2 === 1
}

function lastRawChar(tokens?: Array<{ raw?: string }>): string {
  if (!tokens || tokens.length === 0) return ''
  for (let i = tokens.length - 1; i >= 0; i--) {
    const raw = tokens[i]?.raw
    if (raw && raw.length > 0) return raw[raw.length - 1]
  }
  return ''
}

export function renderMathCode(raw: string, displayMode: boolean, options: KatexOptions = {}): string | null {
  try {
    return katex.renderToString(raw.trim(), { throwOnError: false, ...options, displayMode })
  } catch {
    return null
  }
}

export function mathOnlyInline(code: string): { expr: string; display: boolean } | null {
  const s = code.trim()
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) return { expr: s.slice(2, -2), display: true }
  if (s.startsWith('\\[') && s.endsWith('\\]') && s.length > 4) return { expr: s.slice(2, -2), display: true }
  if (s.startsWith('\\(') && s.endsWith('\\)') && s.length > 4) return { expr: s.slice(2, -2), display: false }
  if (s.startsWith('$') && s.endsWith('$') && s.length > 2 && !s.slice(1, -1).includes('$')) return { expr: s.slice(1, -1), display: false }
  return null
}

/**
 * Match an inline `$...$` or single-line `$$...$$` math expression starting at `index`.
 * Enforces strict single-`$` delimiter boundaries so adjacent/punctuation-touching math
 * like `~$2^{80}$–$2^{85}$:` splits cleanly while currency like `(~$2.5M each at $50k)`
 * stays plain text.
 */
export function matchInlineMathAt(src: string, index: number, prevChar: string): InlineMathMatch | null {
  if (src[index] !== '$') return null
  if (prevChar === '\\' || prevChar === '$') return null

  // Single-line display math: $$...$$
  if (src[index + 1] === '$') {
    if (src[index + 2] === '$') return null
    let i = index + 2
    while (i < src.length) {
      const ch = src[i]
      if (ch === '\\') { i += 2; continue }
      if (ch === '\n' || ch === '\r') return null
      if (ch === '$' && src[i + 1] === '$') {
        if (src[i + 2] === '$') return null
        const body = src.slice(index + 2, i)
        if (!body.trim()) return null
        return { raw: src.slice(index, i + 2), text: body.trim(), displayMode: true }
      }
      i++
    }
    return null
  }

  // Single-dollar inline math: $...$
  if (prevChar && DISALLOWED_BEFORE_OPEN.test(prevChar)) return null
  const firstChar = src[index + 1]
  if (!firstChar || DISALLOWED_AFTER_OPEN.test(firstChar)) return null

  let i = index + 1
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') {
      if (i + 1 >= src.length) return null
      i += 2
      continue
    }
    if (ch === '\n' || ch === '\r' || ch === '`') return null
    if (ch === '$') {
      const body = src.slice(index + 1, i)
      if (!body) return null
      const lastChar = body[body.length - 1]
      if (/\s/.test(lastChar)) return null
      if (DISALLOWED_BEFORE_CLOSE.test(lastChar) && !isEscapedAt(body, body.length - 1)) return null
      const nextChar = src[i + 1] || ''
      if (nextChar === '$') return null
      if (!VALID_AFTER_CLOSE.test(nextChar)) return null
      return { raw: src.slice(index, i + 1), text: body, displayMode: false }
    }
    i++
  }
  return null
}

export function createKatexExtension(options: KatexOptions = {}) {
  const katexOpts: KatexOptions = { throwOnError: false, ...options }
  const renderToken = (token: { text: string; displayMode: boolean }, trailingNewline: boolean) => {
    const html = katex.renderToString(token.text, { ...katexOpts, displayMode: token.displayMode })
    return trailingNewline ? `<div class="katex-block">${html}</div>\n` : html
  }

  return {
    extensions: [
      {
        name: 'inlineKatex',
        level: 'inline' as const,
        start(src: string) {
          let pos = 0
          while (pos < src.length) {
            const idx = src.indexOf('$', pos)
            if (idx === -1) return
            const prev = idx > 0 ? src[idx - 1] : ''
            if (matchInlineMathAt(src, idx, prev)) return idx
            pos = idx + 1
          }
        },
        tokenizer(src: string, tokens: Array<{ raw?: string }>) {
          const match = matchInlineMathAt(src, 0, lastRawChar(tokens))
          if (!match) return
          return {
            type: 'inlineKatex',
            raw: match.raw,
            text: match.text,
            displayMode: match.displayMode,
          }
        },
        renderer(token: any) {
          return renderToken(token, false)
        },
      },
      {
        name: 'blockKatex',
        level: 'block' as const,
        start(src: string) {
          return src.match(/^\$\$[ \t]*\r?\n/m)?.index
        },
        tokenizer(src: string) {
          const match = BLOCK_MATH_RE.exec(src)
          if (!match) return
          return {
            type: 'blockKatex',
            raw: match[0],
            text: match[1].trim(),
            displayMode: true,
          }
        },
        renderer(token: any) {
          return renderToken(token, true)
        },
      },
    ],
  }
}
