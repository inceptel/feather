import { Marked } from 'marked'
import { markedHighlight } from 'marked-highlight'
import markedKatex from 'marked-katex-extension'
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
import { fileUrl, isLocalFileHref } from './path'

const langs: Record<string, any> = {
  javascript, js: javascript, typescript, ts: typescript, python, py: python,
  bash, sh: bash, shell: bash, json, css, html: xml, xml, rust, go, diff, sql, yaml, yml: yaml, markdown, md: markdown,
}
for (const [k, v] of Object.entries(langs)) hljs.registerLanguage(k, v)

const marked = new Marked(
  { gfm: true, breaks: true },
  markedHighlight({
    langPrefix: 'hljs language-',
    highlight(code, lang) {
      if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang }).value
      return code
    },
  }),
  markedKatex({ throwOnError: false }),
)

DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (node.nodeName === 'A' && data.attrName === 'href') {
    const local = isLocalFileHref(data.attrValue)
    if (local) {
      node.setAttribute('data-local-file', local)
      data.attrValue = fileUrl(local)
    }
  }
  if (node.nodeName === 'IMG' && data.attrName === 'src') {
    const local = isLocalFileHref(data.attrValue)
    if (local) data.attrValue = fileUrl(local)
  }
})

const cache = new Map<string, string>()

export function renderMarkdown(text: string): string {
  const hit = cache.get(text)
  if (hit !== undefined) return hit
  const html = marked.parse(String(text || '').trimEnd()) as string
  const safe = DOMPurify.sanitize(html, { ADD_ATTR: ['class', 'target', 'rel', 'data-local-file'], FORBID_TAGS: ['style'] })
  if (cache.size > 1500) cache.delete(cache.keys().next().value!)
  cache.set(text, safe)
  return safe
}

export function ansiToHtml(raw: string): string {
  const html = Anser.ansiToHtml(Anser.escapeForHtml(String(raw || '')))
  return DOMPurify.sanitize(html, { ADD_ATTR: ['style'], FORBID_TAGS: ['style'] })
}
