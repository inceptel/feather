import type { InboxCard } from '../api'

export type InboxFilter = 'inbox' | 'snoozed' | 'archive'
export type SnoozePreset = '4h' | 'evening' | 'tomorrow' | 'weekend' | 'week' | 'month' | 'someday'
export type SwipeAction = 'none' | 'archive' | 'snooze'

export const SOMEDAY_MS = 4_102_444_800_000
export const SWIPE_SHORT_PX = 72

export function resolveSwipeAction(dx: number): SwipeAction {
  if (dx >= SWIPE_SHORT_PX) return 'archive'
  if (dx <= -SWIPE_SHORT_PX) return 'snooze'
  return 'none'
}

export function isCardSnoozed(card: Pick<InboxCard, 'archived' | 'snoozedUntil'>, now = Date.now()): boolean {
  return !card.archived && typeof card.snoozedUntil === 'number' && card.snoozedUntil > now
}

export function filterInboxCards(cards: InboxCard[], filter: InboxFilter, now = Date.now()): InboxCard[] {
  if (filter === 'archive') return cards.filter(c => c.archived)
  if (filter === 'snoozed') {
    return cards
      .filter(c => isCardSnoozed(c, now))
      .sort((a, b) => (a.snoozedUntil || 0) - (b.snoozedUntil || 0))
  }
  return cards.filter(c => !c.archived && !isCardSnoozed(c, now))
}

export function computeSnoozeUntil(preset: SnoozePreset, now = Date.now()): number {
  if (preset === '4h') return now + 4 * 3600_000
  const d = new Date(now)
  if (preset === 'evening') {
    if (d.getHours() >= 18) d.setDate(d.getDate() + 1)
    d.setHours(18, 0, 0, 0)
    return d.getTime()
  }
  if (preset === 'tomorrow') {
    d.setDate(d.getDate() + 1)
    d.setHours(8, 0, 0, 0)
    return d.getTime()
  }
  if (preset === 'weekend') {
    const day = d.getDay()
    const add = day === 6 ? 7 : ((6 - day + 7) % 7 || 7)
    d.setDate(d.getDate() + add)
    d.setHours(9, 0, 0, 0)
    return d.getTime()
  }
  if (preset === 'someday') return SOMEDAY_MS
  if (preset === 'month') {
    d.setDate(d.getDate() + 30)
    d.setHours(9, 0, 0, 0)
    return d.getTime()
  }
  // Next Monday 8:00 AM (or +7 days if already Monday morning)
  const day = d.getDay()
  const add = day === 1 ? 7 : ((8 - day) % 7 || 7)
  d.setDate(d.getDate() + add)
  d.setHours(8, 0, 0, 0)
  return d.getTime()
}

export function previewLine(card: Pick<InboxCard, 'question' | 'summary'>): string {
  const raw = (card.question || card.summary || '').split('\n').map(s => s.trim()).filter(Boolean).join(' · ')
  return raw
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*#>\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
}

export function snoozeLabel(until: number, now = Date.now()): string {
  if (until >= 4_000_000_000_000) return 'Someday'
  const diffH = Math.round((until - now) / 3600_000)
  if (diffH <= 1) return 'in <1h'
  if (diffH < 18) return `in ${diffH}h`
  const d = new Date(until)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export function isEditableTarget(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null
  if (!n) return false
  return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || Boolean(n.isContentEditable)
}

export function formatElapsedDuration(sinceMs: number | null | undefined, now = Date.now()): string {
  if (!sinceMs || !Number.isFinite(sinceMs)) return '0s'
  const sec = Math.max(0, Math.floor((now - sinceMs) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return `${min}m ${String(rem).padStart(2, '0')}s`
  const hr = Math.floor(min / 60)
  return `${hr}h ${String(min % 60).padStart(2, '0')}m`
}
