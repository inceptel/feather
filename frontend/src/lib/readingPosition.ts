// Cancel the user's own scroll movement in the measured screen coordinate.
// This leaves changes from layout, including an image growing above the text
// or a connection banner appearing above the entire scroll pane.
type ReadingPosition = { element: Element; offset: number }

function firstVisible(parent: Element, top: number) {
  const rows = parent.children
  let low = 0, high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  return rows.item(low)
}

function readingPosition(scroll: HTMLElement, column: HTMLElement): ReadingPosition | undefined {
  const viewport = scroll.getBoundingClientRect()
  const top = viewport.top + 1
  // The earlier-messages button may stay put or disappear when a page
  // arrives. Anchor to the existing transcript directly below it.
  let row = firstVisible(column, top)
  if (row?.matches('button')) row = row.nextElementSibling
  if (!row) return
  // A single reply can span several screens, with attachments above its text.
  const block = row.matches('[data-message-id], [data-msg-uuid], .activity-wrap') && firstVisible(row, top)
  let element = block || row
  // When the top of a picture is offscreen, its height can still change
  // while the reader is looking at the paragraph immediately below it.
  if (element.matches('.img-gal.is-open') && element.getBoundingClientRect().top < top) {
    const below = element.nextElementSibling || row.nextElementSibling
    if (below && below.getBoundingClientRect().top < viewport.bottom) element = below
  }
  return { element, offset: element.getBoundingClientRect().top + scroll.scrollTop }
}

function restoreReadingPosition(scroll: HTMLElement, column: HTMLElement, position?: ReadingPosition) {
  if (!position || !column.contains(position.element)) return
  const offset = position.element.getBoundingClientRect().top + scroll.scrollTop
  const shift = offset - position.offset
  if (Math.abs(shift) >= 0.5) scroll.scrollTop += shift
}

export function createReadingPosition(onFollow: (following: boolean) => void) {
  let following = true
  let lastTop = 0
  let lastHeight = 0
  let position: ReadingPosition | undefined

  function follow(value: boolean) {
    following = value
    position = undefined
    onFollow(value)
  }

  function bottom(scroll: HTMLElement, smooth: boolean) {
    follow(true)
    lastHeight = scroll.scrollHeight
    scroll.scrollTo({ top: lastHeight, behavior: smooth ? 'smooth' : 'auto' })
    lastTop = scroll.scrollTop
  }

  // Inspect the viewport before reacting to content changes as well as on
  // scroll. The user can already have moved before a scroll event arrives.
  function update(scroll: HTMLElement, column: HTMLElement) {
    if (!scroll.clientHeight) return false
    const selection = document.getSelection()
    const selecting = selection && !selection.isCollapsed && scroll.contains(selection.anchorNode)
    // A taller pane can clamp scrollTop before new replies arrive in the
    // same frame. Only movement above the old content's new limit is a swipe.
    const keptTop = Math.min(lastTop, lastHeight - scroll.clientHeight)
    const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2
    if (following && (selecting || (scroll.scrollTop < keptTop && !atBottom()))) follow(false)
    if (!following) {
      restoreReadingPosition(scroll, column, position)
      if (atBottom() && !selecting) follow(true)
      else position = readingPosition(scroll, column)
    }
    lastTop = scroll.scrollTop
    lastHeight = scroll.scrollHeight
    return following
  }

  return { bottom, update, pause: () => follow(false) }
}
