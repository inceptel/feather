import { agyName } from '../lib/agentLabel.ts'
import type { ChatMessage, SessionItem } from '../api'

export const INITIAL_PAGE_SIZE = 45
export type Filter = 'Recent' | 'Live' | 'Pinned' | 'All'
export const agentName = (id: string) => ({ codex: 'Codex', claude: 'Claude', omp: 'OMP', agy: agyName() }[id] || id || 'Chat')

export function shortTime(iso: string | number, now = Date.now()) {
  const at = new Date(iso)
  const mins = Math.floor((now - at.getTime()) / 60_000)
  if (!Number.isFinite(mins)) return ''
  if (mins < 1) return 'now'
  if (mins < 60) return mins + 'm'
  if (mins < 24 * 60) return Math.floor(mins / 60) + 'h'
  return at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function dayGroup(iso: string) {
  const d = new Date(iso)
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  if (d >= day) return 'Today'
  day.setDate(day.getDate() - 1)
  if (d >= day) return 'Yesterday'
  day.setDate(day.getDate() - 6)
  return d >= day ? 'This week' : 'Earlier'
}

export function genericTitle(title: string) {
  return !title || /^(?:# AGENTS\.md|[0-9a-f]{8}$|This Feather chat is set up|Generate a concise title|<environment_context>|<system|<permissions |\[feather-sidecar |You are a Feather |You are an? (?:automated |background )?worker)/i.test(title)
}

export function titleFor(s?: SessionItem | null, backup = 'Chat') {
  if (!s) return backup
  if (!genericTitle(s.title)) return s.title.replace(/\s+/g,' ').trim()
  const dir = s.cwd?.split('/').filter(Boolean).at(-1)
  return (dir || agentName(s.agent)) + ' · ' + s.id.slice(0, 8)
}

export function relevant(s: SessionItem) {
  return !s.automated && !s.isSidecarPeer && (!genericTitle(s.title) || s.hasTmux)
}

export function filterText(input: string) {
  return input.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
}

export function localMatch(s: SessionItem, words: string[], children: string[]) {
  const hay = filterText([titleFor(s), s.title, s.cwd, s.id, s.agent, ...children].join(' '))
  return words.every(w => hay.includes(w))
}

// Only the visible conversation, never a tool payload.
export function matchInChat(messages: ChatMessage[], phrase: string) {
  const parts = filterText(phrase).split(' ').filter(Boolean)
  if (!parts.length) return []
  return messages.filter(m => {
    const text = filterText(m.content.filter(b => b.type === 'text').map(b => b.text || '').join(' '))
    return parts.every(p => text.includes(p))
  })
}
