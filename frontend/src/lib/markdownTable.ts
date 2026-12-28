export type TableColKind = 'compact' | 'medium' | 'wide'

export interface TableScrollMetrics {
  scrollLeft: number
  clientWidth: number
  scrollWidth: number
}

export interface TableScrollState {
  scrollable: boolean
  canScrollLeft: boolean
  canScrollRight: boolean
}

export function classifyTableColumns(rows: string[][]): TableColKind[] {
  const colCount = Math.max(0, ...rows.map(r => r.length))
  const kinds: TableColKind[] = []
  for (let col = 0; col < colCount; col++) {
    const values = rows.map(r => (r[col] || '').trim()).filter(Boolean)
    const maxLen = Math.max(0, ...values.map(v => v.length))
    const hasMultiline = values.some(v => /\s{2,}|\n/.test(v))
    const maxWords = Math.max(0, ...values.map(v => v.split(/\s+/).length))
    if (!hasMultiline && maxLen <= 14 && maxWords <= 2) {
      kinds.push('compact')
    } else if (!hasMultiline && maxLen <= 36) {
      kinds.push('medium')
    } else {
      kinds.push('wide')
    }
  }
  return kinds
}

export function computeTableScrollState(metrics: TableScrollMetrics): TableScrollState {
  const scrollable = metrics.scrollWidth > metrics.clientWidth + 1
  return {
    scrollable,
    canScrollLeft: scrollable && metrics.scrollLeft > 2,
    canScrollRight: scrollable && metrics.scrollLeft + metrics.clientWidth < metrics.scrollWidth - 2,
  }
}

function cellVisibleText(cell: Element): string {
  if (typeof cell.querySelector === 'function' && cell.querySelector('.katex-mathml')) {
    const clone = cell.cloneNode(true) as Element
    for (const el of clone.querySelectorAll('.katex-mathml')) el.remove()
    return (clone.textContent || '').trim()
  }
  return (cell.textContent || '').trim()
}

const scrollUpdaters = new WeakMap<Element, () => void>()
let resizeObserver: ResizeObserver | null = null

function observeTableScroll(scrollEl: HTMLElement, update: () => void) {
  scrollUpdaters.set(scrollEl, update)
  if (typeof ResizeObserver === 'undefined') return
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (!entry.target.isConnected) {
          resizeObserver?.unobserve(entry.target)
          continue
        }
        scrollUpdaters.get(entry.target)?.()
      }
    })
  }
  resizeObserver.observe(scrollEl)
}

export function enhanceMarkdownTables(
  root: HTMLElement,
  onExpandTable?: (safeHtml: string, triggerBtn: HTMLButtonElement) => void,
  sanitizeTableHtml?: (rawHtml: string) => string,
): void {
  const doc = root.ownerDocument || document
  const selector = typeof root.matches === 'function' && root.matches('.markdown')
    ? 'table:not([data-feather-table])'
    : '.markdown table:not([data-feather-table])'
  for (const table of root.querySelectorAll<HTMLTableElement>(selector)) {
    table.dataset.featherTable = 'true'
    const rows = Array.from(table.rows)
    const matrix = rows.map(r => Array.from(r.cells).map(cellVisibleText))
    const colKinds = classifyTableColumns(matrix)
    for (let col = 0; col < colKinds.length; col++) {
      const cls = `md-col-${colKinds[col]}`
      for (const row of rows) {
        const cell = row.cells[col]
        if (cell) cell.classList.add(cls)
      }
    }

    const frame = doc.createElement('div')
    frame.className = 'md-table-frame'
    const scroll = doc.createElement('div')
    scroll.className = 'md-table-scroll'

    table.parentNode?.insertBefore(frame, table)
    scroll.appendChild(table)
    frame.appendChild(scroll)

    const syncScroll = () => {
      const st = computeTableScrollState({
        scrollLeft: scroll.scrollLeft,
        clientWidth: scroll.clientWidth,
        scrollWidth: scroll.scrollWidth,
      })
      frame.classList.toggle('is-scrollable', st.scrollable)
      frame.classList.toggle('can-scroll-left', st.canScrollLeft)
      frame.classList.toggle('can-scroll-right', st.canScrollRight)
    }

    scroll.addEventListener('scroll', syncScroll, { passive: true })
    observeTableScroll(scroll, syncScroll)
    syncScroll()
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncScroll)

    if (onExpandTable) {
      frame.classList.add('has-expand')
      const expand = doc.createElement('button')
      expand.type = 'button'
      expand.className = 'md-table-expand'
      expand.setAttribute('aria-label', 'Expand table')
      expand.title = 'Expand table'
      const glyph = doc.createElement('span')
      glyph.className = 'md-table-expand-glyph'
      glyph.setAttribute('aria-hidden', 'true')
      expand.appendChild(glyph)
      expand.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const rawHtml = table.outerHTML
        onExpandTable(sanitizeTableHtml ? sanitizeTableHtml(rawHtml) : rawHtml, expand)
      })
      frame.appendChild(expand)
    }
  }
}
