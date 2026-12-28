import { Show, createSignal, type JSX } from 'solid-js'
import { Icon } from './Icon'
import type { InboxCard } from '../api'
import { resolveSwipeAction } from '../lib/inboxTriage'
import { InboxRichCard } from './InboxRichCard'

export function InboxSwipeRow(props: {
  card: InboxCard
  expanded: boolean
  expand: () => void
  archive: () => void
  snooze: () => void
  children: JSX.Element
}) {
  const [dx, setDx] = createSignal(0)
  const action = () => resolveSwipeAction(dx())
  const archiveLabel = () => props.card.archived ? 'Restore' : 'Archive'
  let start: Touch | undefined
  let suppressUntil = 0

  function begin(e: TouchEvent) {
    start = e.touches.length === 1 && e.touches[0].clientX > 28 ? e.touches[0] : undefined
    setDx(0)
  }
  function move(e: TouchEvent) {
    if (!start) return
    const x = e.touches[0].clientX - start.clientX
    const y = e.touches[0].clientY - start.clientY
    if (!dx()) {
      if (Math.abs(y) > 10 && Math.abs(y) >= Math.abs(x)) { start = undefined; return }
      if (Math.abs(x) < 12 || Math.abs(x) < 1.25 * Math.abs(y)) return
    }
    setDx(Math.max(props.card.archived ? 0 : -116, Math.min(116, x)))
  }
  function end(e: TouchEvent) {
    const gesture = action()
    if (dx()) suppressUntil = performance.now() + 300
    start = undefined
    setDx(0)
    if (e.type === 'touchcancel') return
    if (gesture === 'archive') props.archive()
    if (gesture === 'snooze') props.snooze()
  }

  return <article class="library-item" data-testid="inbox-card" data-card-id={props.card.id}>
    <div class="inbox-swipe">
      <Show when={dx()}>
        <span class="swipe-hint" aria-hidden="true" classList={{ left: dx() < 0, ready: action() !== 'none' }}>
          <Icon name={dx() < 0 ? 'alarm' : props.card.archived ? 'undo' : 'check'} size={18}/>
          {dx() > 0 ? archiveLabel() : 'Snooze'}
        </span>
      </Show>
      <div class="inbox-line" classList={{ swiping: !!dx() }} style={{ transform: dx() ? 'translateX(' + dx() + 'px)' : undefined }}
        onTouchStart={begin} onTouchMove={move} onTouchEnd={end} onTouchCancel={end}
        on:click={e => {
          if (e.detail && performance.now() < suppressUntil) { e.preventDefault(); e.stopPropagation() }
        }}>
        {props.children}
        <Show when={props.card.sessionId && props.card.attachments?.length}>
          <button aria-label="View attachments" title="View attachments" aria-expanded={props.expanded} onClick={props.expand}>
            <Icon name="attach" size={18}/>
          </button>
        </Show>
        <div class="inbox-actions">
          <Show when={!props.card.archived}>
            <button aria-label="Snooze" title="Snooze (s)" onClick={props.snooze}><Icon name="alarm"/></button>
          </Show>
          <button aria-label={archiveLabel()} title={archiveLabel() + ' (e)'} onClick={props.archive}>
            <Icon name={props.card.archived ? 'undo' : 'check'}/>
          </button>
        </div>
      </div>
    </div>
    <Show when={props.expanded}><InboxRichCard card={props.card}/></Show>
  </article>
}
