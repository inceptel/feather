import { Marked, Renderer } from 'marked'
import { createSignal, type Accessor } from 'solid-js'
import DOMPurify from 'dompurify'
import Anser from 'anser'
import { fileUrl, localFilePath } from './path.ts'
import { addHeadingIds, linkTarget } from './linkTarget.ts'
import { createKatexExtension, mathOnlyInline } from './markdownMath.ts'
import { enhanceMarkdownTables } from './markdownTable.ts'

// The parser owns the decision to load a renderer. Prices, ordinary backticks,
// plain fences and unsupported languages need neither download.
const languages = new Set(('javascript js jsx mjs cjs typescript ts tsx mts cts python py gyp ipython ' +
  'bash shell sh zsh json jsonc json5 css xml html xhtml rss atom xjb xsd xsl plist wsf svg ' +
  'rust rs go golang diff patch sql yaml yml markdown md mkdown mkd').split(' '))
const language = (info?: string) => info?.trim().toLowerCase().split(/\s+/, 1)[0] || ''
const mathFence = (lang: string) => /^(math|latex|tex)$/.test(lang)
const [syntax, setSyntax] = createSignal<typeof import('./syntax').default | null>()
let math: typeof import('katex').default | null | undefined
let mathLoad: Promise<void> | undefined
let syntaxLoad: Promise<void> | undefined

function loadMath() {
  return mathLoad ??= Promise.all([
    import('katex'), typeof document !== 'undefined' && import('katex/dist/katex.min.css'),
  ]).then(([mod]) => { math = mod.default }).catch(error => {
    console.warn('[markdown] math unavailable, showing source', error)
    math = null
  })
}

function loadSyntax() {
  return syntaxLoad ??= import('./syntax.ts').then(mod => { setSyntax(mod.default) }).catch(error => {
    console.warn('[markdown] syntax colors unavailable', error)
    setSyntax(null)
  })
}

function highlight(code: string, lang: string) {
  if (!languages.has(lang)) return
  const hljs = syntax()
  if (hljs === undefined) void loadSyntax()
  return hljs?.highlight(code, { language: lang }).value
}

export function highlightSource(code: string, ext: string): string {
  const raw = highlight(code, ext.toLowerCase()) ?? Anser.escapeForHtml(code)
  return DOMPurify.sanitize(raw, { ADD_ATTR: ['class'], FORBID_TAGS: ['style'] })
}

function renderMath(raw: string, displayMode: boolean) {
  return math?.renderToString(raw.trim(), { throwOnError: false, displayMode }) ?? Anser.escapeForHtml(raw)
}

const fallback = new Renderer()
const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    code(token) {
      const lang = language(token.lang)
      if (mathFence(lang)) return `<div class="katex-block">${renderMath(token.text, true)}</div>`
      const text = highlight(token.text, lang)
      if (text === undefined) return false
      return fallback.code({ ...token, text, escaped: true }).replace('class="language-', 'class="hljs language-')
    },
    codespan({ text }) {
      const m = mathOnlyInline(text)
      return m ? renderMath(m.expr, m.display) : false
    },
  },
}, createKatexExtension(renderMath))

if (typeof DOMPurify.addHook === 'function') DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (node.nodeName === 'A' && data.attrName === 'href') {
    const resolved = linkTarget(data.attrValue)
    if (resolved.kind === 'invalid') {
      data.keepAttr = false
      return
    }
    if (resolved.kind === 'file') {
      node.setAttribute('data-local-file', resolved.path)
      if (resolved.line) node.setAttribute('data-local-line', String(resolved.line))
      if (resolved.fragment) node.setAttribute('data-local-fragment', resolved.fragment)
      if (resolved.relative) node.setAttribute('data-local-relative', '1')
      data.attrValue = fileUrl(resolved.path)
    } else if (resolved.kind === 'web') {
      data.attrValue = resolved.href
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    } else if (resolved.kind === 'anchor') {
      node.setAttribute('data-anchor-hash', resolved.hash)
      data.attrValue = `#${resolved.hash}`
    }
  }
  if (node.nodeName === 'IMG' && data.attrName === 'src') {
    const local = localFilePath(data.attrValue)
    if (local) {
      node.setAttribute('data-local-src', local)
      data.attrValue = fileUrl(local)
    }
  }
})

const cache = new Map<string, string | Accessor<string | undefined>>()

export function parseMarkdownHtml(text: string): string | Promise<string> {
  const tokens = marked.lexer(String(text || '').trimEnd())
  if (!/[$`~]/.test(text)) return marked.parser(tokens)
  const pending = new Set<Promise<void>>()
  marked.walkTokens(tokens, token => {
    if (token.type === 'code') {
      const lang = language(token.lang)
      if (languages.has(lang) && syntax() === undefined) pending.add(loadSyntax())
      if (mathFence(lang) && math === undefined) pending.add(loadMath())
    } else if (math === undefined && (token.type === 'inlineKatex' || token.type === 'blockKatex' ||
      (token.type === 'codespan' && mathOnlyInline(token.text)))) pending.add(loadMath())
  })
  return pending.size ? Promise.all(pending).then(() => marked.parser(tokens)) : marked.parser(tokens)
}

function sanitize(html: string) {
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['class', 'target', 'rel', 'data-local-file', 'data-local-line', 'data-local-fragment', 'data-local-relative', 'data-anchor-hash', 'data-local-src'],
    FORBID_TAGS: ['style'],
  })
}

// Only the first use of a formatter is asynchronous. All other messages
// (including plain text on the first load) render in the current frame.
export function renderMarkdown(text: string): string | undefined {
  const hit = cache.get(text)
  if (hit !== undefined) return typeof hit === 'string' ? hit : hit()
  if (cache.size > 1500) cache.delete(cache.keys().next().value!)
  const parsed = parseMarkdownHtml(text)
  if (typeof parsed === 'string') {
    const safe = sanitize(parsed)
    cache.set(text, safe)
    return safe
  }
  const [html, setHtml] = createSignal<string>()
  cache.set(text, html)
  void parsed.then(value => setHtml(sanitize(value))).catch(error => {
    console.warn('[markdown] showing unformatted text', error)
    setHtml(Anser.escapeForHtml(text))
  })
  return html()
}

export function ansiToHtml(raw: string): string {
  const html = Anser.ansiToHtml(Anser.escapeForHtml(String(raw || '')))
  return DOMPurify.sanitize(html, { ADD_ATTR: ['style'], FORBID_TAGS: ['style'] })
}

const BARE_PATH_RE = /(?:^|[\s([{"'])((?:~\/|\/(?:home|Users|tmp|var|etc|opt|srv|mnt|workspace|app)\/)[A-Za-z0-9._\/\-+@]+(?::\d+(?::\d+)?)?)/g
const INLINE_IMG_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i

function linkifyPathsInNode(container: HTMLElement, inlineBareImages = true) {
  if (container.dataset.featherLinkified) return
  container.dataset.featherLinkified = '1'

  // Inline <code>/abs/path:42</code>
  for (const code of container.querySelectorAll('code')) {
    if (code.closest('pre, a')) continue
    const txt = (code.textContent || '').trim()
    if (!/^(?:~\/|\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._\-+@]+)+)(?::\d+(?::\d+)?)?$/.test(txt)) continue
    const res = linkTarget(txt)
    if (res.kind !== 'file') continue
    const a = document.createElement('a')
    a.href = fileUrl(res.path)
    a.className = 'inline-path-link'
    a.setAttribute('data-local-file', res.path)
    if (res.line) a.setAttribute('data-local-line', String(res.line))
    code.parentNode?.insertBefore(a, code)
    a.appendChild(code)
  }

  // Bare paths in text nodes
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let cur: Node | null
  while ((cur = walker.nextNode())) {
    const parent = cur.parentElement
    if (!parent || parent.closest('a, code, pre, script, style, .katex')) continue
    if ((cur.nodeValue || '').includes('/')) nodes.push(cur as Text)
  }
  for (const textNode of nodes) {
    const val = textNode.nodeValue || ''
    BARE_PATH_RE.lastIndex = 0
    let match: RegExpExecArray | null
    let last = 0
    let frag: DocumentFragment | null = null
    while ((match = BARE_PATH_RE.exec(val))) {
      const fullPath = match[1].replace(/[.,;!?)]+$/, '')
      const start = match.index + (match[0].length - match[1].length)
      const res = linkTarget(fullPath)
      if (res.kind !== 'file') continue
      if (!frag) frag = document.createDocumentFragment()
      if (start > last) frag.appendChild(document.createTextNode(val.slice(last, start)))
      const a = document.createElement('a')
      a.href = fileUrl(res.path)
      a.setAttribute('data-local-file', res.path)
      if (res.line) a.setAttribute('data-local-line', String(res.line))
      a.textContent = fullPath
      frag.appendChild(a)
      if (inlineBareImages && INLINE_IMG_EXT_RE.test(res.path)) {
        const img = document.createElement('img')
        img.className = 'md-inline-img'
        img.src = fileUrl(res.path)
        img.alt = fullPath.split('/').pop() || 'image'
        img.loading = 'lazy'
        img.setAttribute('data-local-src', res.path)
        frag.appendChild(img)
      }
      last = start + fullPath.length
    }
    if (frag) {
      if (last < val.length) frag.appendChild(document.createTextNode(val.slice(last)))
      textNode.parentNode?.replaceChild(frag, textNode)
    }
  }
}

function normalizeMarkdownImages(md: HTMLElement, opts?: { inlineImages?: boolean; cwd?: string }) {
  const deferToGallery = opts?.inlineImages === false && Boolean(md.closest('[data-has-gallery="1"]'))
  for (const img of Array.from(md.querySelectorAll<HTMLImageElement>('img'))) {
    const rawSrc = img.getAttribute('src') || ''
    if (!img.getAttribute('data-local-src') && opts?.cwd && rawSrc && !/^(?:https?:|data:|blob:|\/api\/|\/uploads\/|\/assets\/|\/static\/)/i.test(rawSrc)) {
      const resolved = linkTarget(rawSrc, opts.cwd)
      if (resolved.kind === 'file' && !resolved.relative) {
        img.setAttribute('data-local-src', resolved.path)
        img.src = fileUrl(resolved.path)
      }
    }
    if (!deferToGallery) continue
    const parent = img.parentElement
    const resolvedSrc = img.getAttribute('src') || ''
    const label = (img.getAttribute('alt') || img.getAttribute('data-local-src')?.split('/').pop() || 'image').trim()
    if (parent && parent.tagName === 'P') {
      const hasOtherContent = Array.from(parent.childNodes).some(n =>
        n.nodeType === Node.TEXT_NODE
          ? Boolean(n.nodeValue?.trim())
          : (n as Element).tagName !== 'IMG' && (n as Element).tagName !== 'BR',
      )
      if (!hasOtherContent) {
        parent.remove()
        continue
      }
    }
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'md-img-ref'
    chip.setAttribute('data-img-src', resolvedSrc)
    chip.classList.add('glyph-image')
    chip.textContent = label
    img.parentNode?.replaceChild(chip, img)
  }
}

export function enhanceMarkdownDom(
  root: HTMLElement,
  onExpandTable?: (safeHtml: string, triggerBtn: HTMLButtonElement) => void,
  opts?: { inlineImages?: boolean; cwd?: string },
): void {
  const inlineImages = opts?.inlineImages !== false
  for (const md of root.querySelectorAll<HTMLElement>('.markdown')) {
    addHeadingIds(md)
    const deferGallery = !inlineImages && Boolean(md.closest('[data-has-gallery="1"]'))
    linkifyPathsInNode(md, !deferGallery)
    normalizeMarkdownImages(md, opts)
  }
  // Broken local images degrade to a clickable file link
  for (const img of root.querySelectorAll<HTMLImageElement>('.markdown img[data-local-src]')) {
    if (img.dataset.featherImgBound) continue
    img.dataset.featherImgBound = '1'
    img.addEventListener('error', () => {
      const p = img.getAttribute('data-local-src')
      if (!p || !img.parentNode) return
      const a = document.createElement('a')
      a.href = fileUrl(p)
      a.setAttribute('data-local-file', p)
      a.textContent = img.alt ? `${img.alt} (${p})` : p
      img.parentNode.replaceChild(a, img)
    })
  }
  for (const pre of root.querySelectorAll<HTMLElement>('.markdown pre')) {
    if (!pre.querySelector('.code-copy-btn')) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'code-copy-btn'
      btn.textContent = 'Copy'
      pre.appendChild(btn)
    }
    if (!pre.dataset.featherCollapseInit) {
      pre.dataset.featherCollapseInit = '1'
      const raw = pre.querySelector('code')?.textContent || ''
      const lineCount = raw ? raw.replace(/\n$/, '').split('\n').length : 0
      if (lineCount >= 25) {
        const extra = Math.max(1, lineCount - 16)
        pre.classList.add('code-collapsed')
        const toggle = document.createElement('button')
        toggle.type = 'button'
        toggle.className = 'code-expand-btn'
        toggle.textContent = `Show ${extra} more lines (${lineCount} total)`
        toggle.addEventListener('click', () => {
          const collapsed = pre.classList.toggle('code-collapsed')
          toggle.textContent = collapsed ? `Show ${extra} more lines (${lineCount} total)` : 'Collapse code'
        })
        pre.parentNode?.insertBefore(toggle, pre.nextSibling)
      }
    }
  }
  enhanceMarkdownTables(root, onExpandTable, rawHtml => DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ['class', 'target', 'rel', 'data-local-file', 'data-local-line', 'data-anchor-hash'],
    FORBID_TAGS: ['style'],
  }))
}
