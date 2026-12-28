import { Show, createSignal } from 'solid-js'
import { plainLabel } from '../lib/plainLabel'
import { Icon } from './Icon'
import type { InboxCard } from '../api'
import {
  ageLabel, cardBadgeLabel, cardInitials, formatElapsedDuration, hasArchiveAck,
  previewLine, resolveSwipeAction, snoozeLabel, tightBubbleText,
  type InboxFilter, type SwipeAction,
} from '../lib/inboxTriage'

export function InboxSwipeRow(props: {
  card: InboxCard
  now: number
  index: number
  selected: boolean
  filter: InboxFilter
  onSelect: (card: InboxCard) => void
  onArchive: (card: InboxCard) => void
  onDismiss: (card: InboxCard) => void
  onSnooze: (card: InboxCard) => void
  onList: (card: InboxCard) => void
  onApplySuggestion?: (card: InboxCard) => void
}) {
  const [dx, setDx] = createSignal(0)
  const [swiping, setSwiping] = createSignal(false)

  let touch: { x0: number; y0: number; locked: 'h' | 'v' | null } | null = null
  let suppressClick = false

  const action = (): SwipeAction => resolveSwipeAction(dx(), props.card.archived)

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length !== 1) return
    const t = e.touches[0]
    if (t.clientX < 28) return // preserve edge swipe for sidebar
    touch = { x0: t.clientX, y0: t.clientY, locked: null }
  }

  function onTouchMove(e: TouchEvent) {
    if (!touch || !e.touches.length) return
    const curX = e.touches[0].clientX - touch.x0
    const curY = e.touches[0].clientY - touch.y0
    if (!touch.locked) {
      if (Math.abs(curY) > 10 && Math.abs(curY) >= Math.abs(curX)) {
        touch.locked = 'v'
        return
      }
      if (Math.abs(curX) > 12 && Math.abs(curX) > Math.abs(curY) * 1.25) {
        touch.locked = 'h'
        setSwiping(true)
      }
    }
    if (touch.locked === 'h') {
      e.preventDefault()
      setDx(Math.max(-230, Math.min(230, curX)))
    }
  }

  function onTouchEnd() {
    if (!touch) return
    const wasH = touch.locked === 'h'
    const act = action()
    touch = null
    setSwiping(false)
    setDx(0)
    if (!wasH) return
    suppressClick = true
    setTimeout(() => { suppressClick = false }, 220)
    if (act === 'archive') props.onArchive(props.card)
    else if (act === 'dismiss') props.onDismiss(props.card)
    else if (act === 'snooze') props.onSnooze(props.card)
    else if (act === 'list') props.onList(props.card)
  }

  const ack = () => hasArchiveAck(props.card)
  const bgTone = () => {
    const a = action()
    if (a === 'archive') return 'tone-archive'
    if (a === 'dismiss') return 'tone-dismiss'
    if (a === 'snooze') return 'tone-snooze'
    if (a === 'list') return 'tone-list'
    return dx() > 0 ? 'tone-hint-right' : dx() < 0 ? 'tone-hint-left' : ''
  }

  const leftCue = () => {
    const a = action()
    if (a === 'dismiss') return <><Icon name="close" size={18}/>Dismiss</>
    return props.card.archived ? <><Icon name="undo" size={18}/>Restore</> : <><Icon name="check" size={18}/>Archive</>
  }

  const rightCue = () => {
    const a = action()
    if (a === 'list') return <><Icon name="list" size={18}/>Lists</>
    return <><Icon name="alarm" size={18}/>Snooze</>
  }

  return (
    <div class="imsg-swipe-shell" data-testid="inbox-card" data-card-id={props.card.id}>
      <Show when={swiping() || dx() !== 0}>
        <div class={`imsg-swipe-bg ${bgTone()}`}>
          <span class={`imsg-swipe-cue ${dx() > 0 ? 'show' : ''}`}>{leftCue()}</span>
          <span class={`imsg-swipe-cue ${dx() < 0 ? 'show' : ''}`}>{rightCue()}</span>
        </div>
      </Show>

      <div
        class={`imsg-row ${props.selected ? 'on' : ''} ${swiping() ? 'swiping' : ''}`}
        style={dx() !== 0 ? { transform: `translateX(${dx()}px)` } : undefined}
        role="button"
        tabIndex={0}
        onClick={() => { if (!suppressClick) props.onSelect(props.card) }}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onSelect(props.card) } }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <i class={`imsg-dot ${props.card.unread ? 'unread' : ''}`} aria-hidden="true" />
        <div class="imsg-av">{cardInitials(props.card)}</div>
        <div class="imsg-rcopy">
          <div class="imsg-rtop">
            <span class="imsg-rname">{props.card.chatTitle || props.card.headline}</span>
            <time class="imsg-rtime">{ageLabel(props.card.updatedAt)}</time>
          </div>
          <div class="imsg-rtxt">
            {props.card.snoozedUntil && props.filter === 'snoozed'
              ? `Returns ${snoozeLabel(props.card.snoozedUntil)} · ${previewLine(props.card)}`
              : tightBubbleText(props.card)}
          </div>
          <div class="imsg-rtags">
            <span class="imsg-tag">{cardBadgeLabel(props.card)}</span>
            <Show when={props.card.liveActivity?.working}>
              <span class="imsg-tag working" data-testid="row-working-pill">
                <i class="imsg-work-dot" aria-hidden="true" />
                Working · {formatElapsedDuration(props.card.liveActivity?.since, props.now)}
              </span>
            </Show>
            <Show when={(props.card.attachments?.length || 0) > 0}><span class="imsg-tag vis">Visual</span></Show>
            <Show when={ack()}><span class="imsg-tag ack"><Icon name="check" size={12}/>Archive OK</span></Show>
          </div>
          <Show when={!props.card.archived && props.card.suggestion ? props.card.suggestion : null} keyed>{(sug) => (
            <div class={`imsg-sug-row act-${sug.action}`} onClick={e => e.stopPropagation()}>
              <span class="imsg-sug-lbl" title={sug.reason}><Icon name="sparkles" size={14}/><span>{plainLabel(sug.label)}</span></span>
              <Show when={props.onApplySuggestion}>
                <button
                  type="button"
                  class="imsg-sug-do"
                  data-testid="row-apply-suggestion"
                  onClick={() => props.onApplySuggestion?.(props.card)}
                >
                  {sug.action === 'reply' ? 'Draft' : 'Do it'}
                </button>
              </Show>
            </div>
          )}</Show>
        </div>
        <div class="imsg-row-hover-acts" onClick={e => e.stopPropagation()}>
          <Show when={!props.card.archived}>
            <button type="button" class="imsg-mini-act" title="Move to List (l)" aria-label="Move to List" onClick={() => props.onList(props.card)}><Icon name="list" size={16}/></button>
            <button type="button" class="imsg-mini-act" title="Snooze (s)" aria-label="Snooze" onClick={() => props.onSnooze(props.card)}><Icon name="alarm" size={16}/></button>
          </Show>
          <button
            type="button"
            class="imsg-mini-act arch"
            title={props.card.archived ? 'Restore to Inbox' : 'Archive (e)'}
            aria-label={props.card.archived ? 'Restore' : 'Archive'}
            onClick={() => props.onArchive(props.card)}
          ><Icon name={props.card.archived ? 'undo' : 'check'}/></button>
        </div>
      </div>
    </div>
  )
}
