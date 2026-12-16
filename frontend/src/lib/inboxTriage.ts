import type { InboxCard } from '../api'

export type InboxFilter = 'all' | 'action' | 'updates' | 'email' | 'chat' | 'snoozed' | 'done'
export type SnoozePreset = '4h' | 'evening' | 'tomorrow' | 'weekend' | 'week' | 'month' | 'someday'
export type SwipeAction = 'none' | 'archive' | 'dismiss' | 'snooze' | 'list'

export const SOMEDAY_MS = 4_102_444_800_000
export const SWIPE_SHORT_PX = 72
export const SWIPE_LONG_PX = 168

export function resolveSwipeAction(dx: number, archived = false): SwipeAction {
  if (dx >= SWIPE_LONG_PX) return archived ? 'archive' : 'dismiss'
  if (dx >= SWIPE_SHORT_PX) return 'archive'
  if (dx <= -SWIPE_LONG_PX) return 'list'
  if (dx <= -SWIPE_SHORT_PX) return 'snooze'
  return 'none'
}

export function isCardSnoozed(card: Pick<InboxCard, 'archived' | 'snoozedUntil'>, now = Date.now()): boolean {
  return !card.archived && typeof card.snoozedUntil === 'number' && card.snoozedUntil > now
}

export function cardSource(card: Pick<InboxCard, 'source' | 'sessionId' | 'headline' | 'chatTitle' | 'summary'>): 'email' | 'chat' | 'alert' | 'digest' {
  if (card.source === 'email' || card.source === 'chat' || card.source === 'alert' || card.source === 'digest') return card.source
  if (card.sessionId) return 'chat'
  if (/^Schedule failed:/i.test(card.headline || card.chatTitle || '')) return 'alert'
  const body = card.summary || ''
  if (body.includes('Needs action:') || body.includes('Filtered silently:')) return 'email'
  return 'digest'
}

export function filterInboxCards(cards: InboxCard[], filter: InboxFilter, now = Date.now()): InboxCard[] {
  if (filter === 'done') return cards.filter(c => c.archived)
  if (filter === 'snoozed') {
    return cards
      .filter(c => isCardSnoozed(c, now))
      .sort((a, b) => (a.snoozedUntil || 0) - (b.snoozedUntil || 0))
  }
  const active = cards.filter(c => !c.archived && !isCardSnoozed(c, now))
  if (filter === 'action') return active.filter(c => c.kind === 'needs_you')
  if (filter === 'updates') return active.filter(c => c.kind !== 'needs_you')
  if (filter === 'email') return active.filter(c => cardSource(c) === 'email')
  if (filter === 'chat') return active.filter(c => cardSource(c) === 'chat')
  return active
}

export function countStaleActive(cards: InboxCard[], hours = 72, now = Date.now()): number {
  const cutoff = now - hours * 3600_000
  return cards.filter(c => !c.archived && !isCardSnoozed(c, now) && (c.updatedAt || 0) < cutoff).length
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

export function ageLabel(ms: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - ms) / 60_000))
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

export function snoozeLabel(until: number, now = Date.now()): string {
  if (until >= 4_000_000_000_000) return 'Someday'
  const diffH = Math.round((until - now) / 3600_000)
  if (diffH <= 1) return 'in <1h'
  if (diffH < 18) return `in ${diffH}h`
  const d = new Date(until)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export function cardInitials(card: Pick<InboxCard, 'chatTitle' | 'headline'>): string {
  const raw = (card.chatTitle || card.headline || '?').replace(/^Scheduled:\s*/i, '').trim()
  const words = raw.split(/[\s/@._-]+/).filter(Boolean)
  const chars = ((words[0]?.[0] || '') + (words[1]?.[0] || words[0]?.[1] || '')).toUpperCase()
  return chars || '?'
}

export function cardAvatarTone(card: Pick<InboxCard, 'agent' | 'source' | 'sessionId' | 'headline' | 'chatTitle' | 'summary'>): string {
  if (card.agent === 'agy') return 'tone-agy'
  if (card.agent === 'claude') return 'tone-claude'
  if (card.agent === 'omp') return 'tone-omp'
  if (card.agent === 'codex') return 'tone-codex'
  const src = cardSource(card)
  if (src === 'email') return 'tone-email'
  if (src === 'alert') return 'tone-alert'
  return 'tone-note'
}

export function cardBadgeLabel(card: Pick<InboxCard, 'agent' | 'source' | 'sessionId' | 'headline' | 'chatTitle' | 'summary'>): string {
  if (card.agent === 'agy') return 'AGY'
  if (card.agent === 'claude') return 'Claude'
  if (card.agent === 'omp') return 'OMP'
  if (card.agent === 'codex') return 'Codex'
  const src = cardSource(card)
  if (src === 'email') return 'Email'
  if (src === 'alert') return 'Alert'
  return 'Note'
}

export function hasArchiveAck(card: Pick<InboxCard, 'summary' | 'rawText'>): boolean {
  const hay = `${card.summary || ''}\n${card.rawText || ''}`
  return /nothing to see here|okay to archive|ok to archive|no reply needed|false alarm/i.test(hay)
}

export function tightBubbleText(card: Pick<InboxCard, 'headline' | 'summary' | 'question'>): string {
  const p = previewLine(card)
  if (p.length <= 110) return p || card.headline
  return `${p.slice(0, 107).trimEnd()}…`
}

export const SNOOZE_PRESET_LABELS: Record<SnoozePreset, string> = {
  '4h': 'Snoozed +4h',
  evening: 'Snoozed to 6pm',
  tomorrow: 'Snoozed to tomorrow 8am',
  weekend: 'Snoozed to weekend',
  week: 'Snoozed to next week',
  month: 'Snoozed 1 month',
  someday: 'Snoozed to Someday',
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

export function collectVisibleCardIds(container: HTMLElement | undefined, fallbackCards: InboxCard[]): string[] {
  if (!container) return fallbackCards.slice(0, 8).map(c => c.id)
  const box = container.getBoundingClientRect()
  const nodes = container.querySelectorAll<HTMLElement>('[data-card-id]')
  const out: string[] = []
  for (const el of nodes) {
    const r = el.getBoundingClientRect()
    if (r.bottom > box.top + 8 && r.top < box.bottom - 8) {
      const id = el.dataset.cardId
      if (id) out.push(id)
    }
  }
  return out.length ? out : fallbackCards.slice(0, 8).map(c => c.id)
}
