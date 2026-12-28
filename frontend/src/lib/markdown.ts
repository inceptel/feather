import { Marked } from 'marked'
import { markedHighlight } from 'marked-highlight'
import DOMPurify from 'dompurify'
import Anser from 'anser'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import rust from 'highlight.js/lib/languages/rust'
import go from 'highlight.js/lib/languages/go'
import diff from 'highlight.js/lib/languages/diff'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'
import markdown from 'highlight.js/lib/languages/markdown'
import { fileUrl, localFilePath } from './path.ts'
import { addHeadingIds, linkTarget } from './linkTarget.ts'
import { createKatexExtension, mathOnlyInline, renderMathCode } from './markdownMath.ts'
import { enhanceMarkdownTables } from './markdownTable.ts'

const langs: Record<string, any> = {
  javascript, js: javascript, typescript, ts: typescript, python, py: python,
  bash, sh: bash, shell: bash, json, css, html: xml, xml, rust, go, diff, sql, yaml, yml: yaml, markdown, md: markdown,
}
for (const [k, v] of Object.entries(langs)) hljs.registerLanguage(k, v)

export function highlightSource(code: string, ext: string): string {
  const lang = hljs.getLanguage(ext) ? ext : ''
  const raw = lang ? hljs.highlight(code, { language: lang }).value : Anser.escapeForHtml(code)
  return DOMPurify.sanitize(raw, { ADD_ATTR: ['class'], FORBID_TAGS: ['style'] })
}

const marked = new Marked(
  {
    gfm: true,
    breaks: true,
    renderer: {
      code({ text, lang }: { text: string; lang?: string }) {
        const l = (lang || '').trim().toLowerCase()
        if (l === 'math' || l === 'latex' || l === 'tex') {
          const html = renderMathCode(text, true)
          if (html) return `<div class="katex-block">${html}</div>`
        }
        return false
      },
      codespan({ text }: { text: string }) {
        const m = mathOnlyInline(text)
        if (m) {
          const html = renderMathCode(m.expr, m.display)
          if (html) return html
        }
        return false
      },
    },
  },
  markedHighlight({
    langPrefix: 'hljs language-',
    highlight(code, lang) {
      if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang }).value
      return code
    },
  }),
  createKatexExtension({ throwOnError: false }),
)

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

const cache = new Map<string, string>()

export function parseMarkdownHtml(text: string): string {
  return marked.parse(String(text || '').trimEnd()) as string
}

export function renderMarkdown(text: string): string {
  const hit = cache.get(text)
  if (hit !== undefined) return hit
  const html = parseMarkdownHtml(text)
  const safe = DOMPurify.sanitize(html, {
    ADD_ATTR: ['class', 'target', 'rel', 'data-local-file', 'data-local-line', 'data-local-fragment', 'data-local-relative', 'data-anchor-hash', 'data-local-src'],
    FORBID_TAGS: ['style'],
  })
  if (cache.size > 1500) cache.delete(cache.keys().next().value!)
  cache.set(text, safe)
  return safe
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
  const mdRoots: HTMLElement[] = []
  if (typeof root.matches === 'function' && root.matches('.markdown')) mdRoots.push(root)
  mdRoots.push(...Array.from(root.querySelectorAll<HTMLElement>('.markdown')))
  for (const md of mdRoots) {
    addHeadingIds(md)
    const deferGallery = !inlineImages && Boolean(md.closest('[data-has-gallery="1"]'))
    linkifyPathsInNode(md, !deferGallery)
    normalizeMarkdownImages(md, opts)
    // Broken local images degrade to a clickable file link
    for (const img of md.querySelectorAll<HTMLImageElement>('img[data-local-src]')) {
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
    for (const pre of md.querySelectorAll<HTMLElement>('pre')) {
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
  }
  enhanceMarkdownTables(root, onExpandTable, rawHtml => DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ['class', 'target', 'rel', 'data-local-file', 'data-local-line', 'data-anchor-hash'],
    FORBID_TAGS: ['style'],
  }))
}
