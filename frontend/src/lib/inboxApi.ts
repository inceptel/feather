import { req, post } from './request'

export interface InboxAttachment {
  type: 'image' | 'mermaid' | 'chart' | 'carousel' | 'html' | 'video' | 'audio' | 'markdown'
  title?: string
  target?: string
  src?: string
  url?: string
  caption?: string
  slides?: Array<{ title?: string; src?: string; target?: string; caption?: string }>
  code?: string
}

export interface InboxCard {
  id: string
  kind: 'needs_you' | 'update' | 'digest'
  source?: 'email' | 'chat' | 'alert' | 'digest'
  sessionId: string | null
  agent?: string
  chatTitle: string
  headline: string
  summary: string
  question: string | null
  rawText?: string
  attachments?: InboxAttachment[]
  unread: boolean
  archived: boolean
  snoozedUntil?: number | null
  updatedAt: number
  createdAt?: number
  liveActivity?: { working: boolean; status: string; since: number } | null
}

export type InboxPatch = Partial<Pick<InboxCard, 'unread' | 'archived' | 'snoozedUntil'>>

export const fetchInbox = (archived = false) =>
  req<{ cards: InboxCard[]; unread: number }>(`/api/inbox${archived ? '?archived=1' : ''}`)
export const markInbox = (id: string, patch: InboxPatch) =>
  post<InboxCard>(`/api/inbox/${encodeURIComponent(id)}/mark`, patch)
export const bulkMarkInbox = (body: { ids?: string[]; scope?: 'updates'; patch: InboxPatch }) =>
  post<{ ids: string[] }>('/api/inbox/bulk', body)
export const clearInboxForChat = (sessionId: string) =>
  post<{ ok: boolean; cleared: number; ids: string[] }>(`/api/inbox/session/${encodeURIComponent(sessionId)}/clear`, {})
