import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdownHtml } from '../frontend/src/lib/markdown.ts'
import { matchInlineMathAt, mathOnlyInline } from '../frontend/src/lib/markdownMath.ts'
import { classifyTableColumns, computeTableScrollState, enhanceMarkdownTables } from '../frontend/src/lib/markdownTable.ts'

function countMatches(html: string, re: RegExp): number {
  return (html.match(re) || []).length
}

test('inline KaTeX renders adjacent and punctuation-touching expressions cleanly without errors', () => {
  const repro = "**Why NSA + Chrome panicked even if today's math is only ~$2^{80}$–$2^{85}$:**"
  const html = parseMarkdownHtml(repro)

  assert.equal(countMatches(html, /class="katex"/g), 2, `expected 2 katex spans in: ${html}`)
  assert.equal(countMatches(html, /katex-error/g), 0, `unexpected katex-error in: ${html}`)
  assert.match(html, /<strong>Why NSA \+ Chrome panicked even if today&#39;s math is only ~<span class="katex">/)
  assert.match(html, /<annotation encoding="application\/x-tex">2\^\{80\}<\/annotation>/)
  assert.match(html, /<annotation encoding="application\/x-tex">2\^\{85\}<\/annotation>/)
  assert.match(html, /<\/span>–<span class="katex">/)
  assert.match(html, /:<\/strong>/)

  for (const [md, expectedTex] of [
    ['Range $2^{80}$-$2^{85}$ here', ['2^{80}', '2^{85}']],
    ['Ratio $a$/$b$ and ($\\le 2^{56}$)', ['a', 'b', '\\le 2^{56}']],
    ['Use **$2^{64}$** and $k$-means.', ['2^{64}', 'k']],
    ['Escaped dollar inside math: $x = \\$5$.', ['x = \\$5']],
    ['Inline display $$E = mc^2$$ works.', ['E = mc^2']],
    ['Codespan math `$E = mc^2$` still works.', ['E = mc^2']],
  ] as const) {
    const out = parseMarkdownHtml(md)
    assert.equal(countMatches(out, /katex-error/g), 0, `unexpected error for: ${md}`)
    assert.equal(countMatches(out, /class="katex"/g), expectedTex.length, `wrong katex count for: ${md}`)
    for (const tex of expectedTex) {
      assert.ok(out.includes(`>${tex}</annotation>`), `missing ${tex} in ${out}`)
    }
  }

  const blockHtml = parseMarkdownHtml('$$\n\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\n$$')
  assert.equal(countMatches(blockHtml, /class="katex-block"/g), 1)
  assert.equal(countMatches(blockHtml, /katex-error/g), 0)
})

test('currency amounts never falsely trigger KaTeX, even alongside real inline math', () => {
  const currencyOnlyCases = [
    '(~$2.5M each at $50k)',
    '(~$2.7T)',
    '$2.5M each',
    'His ~1.1M BTC is split across **~22,000 separate 50-BTC blocks** (~$2.5M each at $50k). So an attack has to get **under ~$2.5M per key** before touching it.',
    'Cost range is $5–$10 or ~$2.5M–$5M across regions.',
    '~5 hours (~$1M) vs ~1 minute (~$4k) on current hardware.',
    'Price jumped from $5.00 to $12.50 ($7.50 gain).',
    'Prices in US$5 and CA$10 with env $FOO and $BAR.',
    'Price is $50 and literal code is `$` here.',
  ]

  for (const md of currencyOnlyCases) {
    const html = parseMarkdownHtml(md)
    assert.equal(countMatches(html, /class="katex"/g), 0, `false positive KaTeX for: ${md}\nHTML: ${html}`)
    assert.equal(countMatches(html, /katex-error/g), 0, `false positive KaTeX error for: ${md}`)
  }

  // Mixed currency + real math in the same paragraph
  const mixed = 'Costs $4k ($\\le 2^{56}$ ops) or (~$2.5M each at $50k) and ($2.7T), while math is ~$2^{80}$–$2^{85}$:'
  const mixedHtml = parseMarkdownHtml(mixed)
  assert.equal(countMatches(mixedHtml, /class="katex"/g), 3, `expected 3 math spans in mixed text: ${mixedHtml}`)
  assert.equal(countMatches(mixedHtml, /katex-error/g), 0)
  assert.ok(mixedHtml.includes('Costs $4k'))
  assert.ok(mixedHtml.includes('~$2.5M each at $50k'))
  assert.ok(mixedHtml.includes('$2.7T'))
  assert.ok(mixedHtml.includes('>\\le 2^{56}</annotation>'))
  assert.ok(mixedHtml.includes('>2^{80}</annotation>'))
  assert.ok(mixedHtml.includes('>2^{85}</annotation>'))

  // Direct scanner boundary checks
  assert.equal(matchInlineMathAt('$2.5M each at $50k', 0, '~'), null)
  assert.equal(matchInlineMathAt('$5–$10', 0, ' '), null)
  assert.equal(matchInlineMathAt('$x$', 0, 'S'), null)
  assert.deepEqual(matchInlineMathAt('$2^{80}$–$2^{85}$:', 0, '~'), {
    raw: '$2^{80}$',
    text: '2^{80}',
    displayMode: false,
  })
  assert.deepEqual(mathOnlyInline('$E = mc^2$'), { expr: 'E = mc^2', display: false })
  assert.equal(mathOnlyInline('$2.5M each'), null)
})

test('classifyTableColumns and computeTableScrollState handle compact/medium/wide columns and scroll cues', () => {
  const kinds = classifyTableColumns([
    ['Service', 'Port', 'Break Level', 'Estimate (1M H100s)'],
    ['feather-v3', '4875', '2^64 (severe break)', '~1 minute (~$4k) (Quantum: ~1–10 hrs on ~2k logical qubits, does not exist yet)'],
  ])
  assert.deepEqual(kinds, ['compact', 'compact', 'medium', 'wide'])

  assert.deepEqual(computeTableScrollState({ scrollLeft: 0, clientWidth: 700, scrollWidth: 700 }), {
    scrollable: false,
    canScrollLeft: false,
    canScrollRight: false,
  })
  assert.deepEqual(computeTableScrollState({ scrollLeft: 0, clientWidth: 360, scrollWidth: 520 }), {
    scrollable: true,
    canScrollLeft: false,
    canScrollRight: true,
  })
  assert.deepEqual(computeTableScrollState({ scrollLeft: 80, clientWidth: 360, scrollWidth: 520 }), {
    scrollable: true,
    canScrollLeft: true,
    canScrollRight: true,
  })
  assert.deepEqual(computeTableScrollState({ scrollLeft: 160, clientWidth: 360, scrollWidth: 520 }), {
    scrollable: true,
    canScrollLeft: true,
    canScrollRight: false,
  })
})

test('enhanceMarkdownTables wraps tables in .md-table-frame > .md-table-scroll and wires top-corner expand without blank footer', () => {
  type Listener = (ev: any) => void

  class FakeClassList {
    private set = new Set<string>()
    add(...names: string[]) { for (const n of names) this.set.add(n) }
    remove(...names: string[]) { for (const n of names) this.set.delete(n) }
    toggle(name: string, force?: boolean) {
      const next = force ?? !this.set.has(name)
      if (next) this.set.add(name); else this.set.delete(name)
      return next
    }
    contains(name: string) { return this.set.has(name) }
  }

  class FakeElement {
    tagName: string
    classList = new FakeClassList()
    dataset: Record<string, string> = {}
    attrs = new Map<string, string>()
    children: FakeElement[] = []
    parentNode: FakeElement | null = null
    listeners = new Map<string, Listener[]>()
    textContent = ''
    title = ''
    type = ''
    scrollLeft = 0
    clientWidth = 700
    scrollWidth = 700
    ownerDocument: any
    rows: Array<{ cells: FakeElement[] }> = []
    outerHTML = '<table>...</table>'

    constructor(tagName: string, ownerDocument: any) {
      this.tagName = tagName.toUpperCase()
      this.ownerDocument = ownerDocument
    }
    get className() { return '' }
    set className(v: string) { for (const c of v.split(/\s+/).filter(Boolean)) this.classList.add(c) }
    setAttribute(k: string, v: string) { this.attrs.set(k, v) }
    getAttribute(k: string) { return this.attrs.get(k) ?? null }
    appendChild(child: FakeElement) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child)
        if (idx >= 0) child.parentNode.children.splice(idx, 1)
      }
      child.parentNode = this
      this.children.push(child)
      return child
    }
    insertBefore(newNode: FakeElement, ref: FakeElement | null) {
      const idx = ref ? this.children.indexOf(ref) : -1
      newNode.parentNode = this
      if (idx >= 0) this.children.splice(idx, 0, newNode)
      else this.children.push(newNode)
      return newNode
    }
    addEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type) || []
      list.push(fn)
      this.listeners.set(type, list)
    }
    dispatch(type: string, ev: any = { stopPropagation() {} }) {
      for (const fn of this.listeners.get(type) || []) fn(ev)
    }
    querySelector(sel: string) {
      return sel === '.katex-mathml' ? this.children.find(c => c.classList.contains('katex-mathml')) || null : null
    }
    querySelectorAll(sel: string): any[] {
      if (sel === '.katex-mathml') return this.children.filter(c => c.classList.contains('katex-mathml'))
      if (sel.includes('table')) return this.children.filter(c => c.tagName === 'TABLE' && !c.dataset.featherTable)
      return []
    }
    matches(sel: string) {
      return sel === '.markdown' && this.classList.contains('markdown')
    }
    cloneNode(): FakeElement {
      const copy = new FakeElement(this.tagName, this.ownerDocument)
      copy.textContent = this.textContent
      copy.children = this.children.map(c => {
        const cc = c.cloneNode()
        cc.parentNode = copy
        return cc
      })
      return copy
    }
    remove() {
      if (!this.parentNode) return
      const idx = this.parentNode.children.indexOf(this)
      if (idx >= 0) this.parentNode.children.splice(idx, 1)
      this.parentNode = null
    }
  }

  const fakeDoc = { createElement: (tag: string) => new FakeElement(tag, fakeDoc) }
  const root = new FakeElement('div', fakeDoc)
  const table = new FakeElement('table', fakeDoc)
  table.outerHTML = '<table><thead><tr><th>Bits</th><th>Notes</th></tr></thead></table>'

  const cellMath = new FakeElement('td', fakeDoc)
  cellMath.textContent = '2^64'
  const cellLong = new FakeElement('td', fakeDoc)
  cellLong.textContent = '~1 minute (~$4k) on hypothetical hardware that does not exist yet'
  table.rows = [{ cells: [cellMath, cellLong] }]
  root.appendChild(table)

  let expandedHtml = ''
  enhanceMarkdownTables(
    root as unknown as HTMLElement,
    (safeHtml) => { expandedHtml = safeHtml },
    raw => `SAFE:${raw}`,
  )

  assert.equal(table.dataset.featherTable, 'true')
  assert.ok(cellMath.classList.contains('md-col-compact'))
  assert.ok(cellLong.classList.contains('md-col-wide'))

  const frame = root.children[0]
  assert.ok(frame.classList.contains('md-table-frame'))
  assert.ok(frame.classList.contains('has-expand'))
  assert.equal(frame.classList.contains('is-scrollable'), false)

  const scroll = frame.children[0]
  assert.ok(scroll.classList.contains('md-table-scroll'))
  assert.equal(scroll.children[0], table)

  const expandBtn = frame.children[1]
  assert.ok(expandBtn.classList.contains('md-table-expand'))
  assert.equal(expandBtn.getAttribute('aria-label'), 'Expand table')
  assert.equal(expandBtn.children[0].textContent, '', 'the button draws its icon in CSS and carries no symbol text')

  // Scroll overflow dynamically toggles scroll cue classes
  scroll.scrollWidth = 960
  scroll.clientWidth = 700
  scroll.scrollLeft = 0
  scroll.dispatch('scroll')
  assert.equal(frame.classList.contains('is-scrollable'), true)
  assert.equal(frame.classList.contains('can-scroll-left'), false)
  assert.equal(frame.classList.contains('can-scroll-right'), true)

  scroll.scrollLeft = 260
  scroll.dispatch('scroll')
  assert.equal(frame.classList.contains('can-scroll-left'), true)
  assert.equal(frame.classList.contains('can-scroll-right'), false)

  // Clicking expand passes sanitized table HTML
  expandBtn.dispatch('click')
  assert.equal(expandedHtml, `SAFE:${table.outerHTML}`)

  // Direct .markdown root (as in WikiView) uses table selector without requiring descendant .markdown
  const mdRoot = new FakeElement('div', fakeDoc)
  mdRoot.classList.add('markdown')
  let usedSelector = ''
  mdRoot.querySelectorAll = (sel: string) => {
    usedSelector = sel
    return sel === 'table:not([data-feather-table])' ? mdRoot.children.filter(c => c.tagName === 'TABLE') : []
  }
  const directTable = new FakeElement('table', fakeDoc)
  const directCell = new FakeElement('td', fakeDoc)
  directCell.textContent = 'Short'
  directTable.rows = [{ cells: [directCell] }]
  mdRoot.appendChild(directTable)
  enhanceMarkdownTables(mdRoot as unknown as HTMLElement)
  assert.equal(usedSelector, 'table:not([data-feather-table])')
  assert.equal(directTable.dataset.featherTable, 'true')
  assert.ok(mdRoot.children[0].classList.contains('md-table-frame'))
})
