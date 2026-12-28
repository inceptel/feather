import { req, post } from './request'

export interface InboxCounts {
  action: number
  updates: number
  email: number
  chat: number
  alert: number
  snoozed: number
  unread: number
}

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
  lastHuhAt?: number
  lastReply?: { text: string; at: number }
  meta?: { from?: string; subject?: string; emailId?: string | null }
  liveActivity?: { working: boolean; status: string; since: number } | null
  suggestion?: InboxSuggestion | null
}

export interface InboxSuggestion {
  action: 'archive' | 'snooze' | 'reply' | 'list' | 'huh'
  label: string
  reason: string
  draft?: string | null
  snoozePreset?: '4h' | 'evening' | 'tomorrow' | 'weekend' | 'week' | 'month' | 'someday' | null
  listBucket?: 'read' | 'buy' | 'watch' | null
  confidence: number
  model?: string
  forCardUpdatedAt?: number
  updatedAt: number
}

export interface InboxCopilotStatus {
  running: boolean
  activeCount: number
  preppedCount: number
  pendingCount: number
  lastRunAt: number
  lastFinishedAt: number
  lastError: string | null
}

export interface InboxRouteCandidate {
  sessionId: string
  title: string
  agent: string
  score: number
}

export type AutoSwipeAction = 'archive' | 'snooze_tomorrow' | 'snooze_weekend' | 'snooze_someday' | 'list_read' | 'list_buy' | 'list_watch'

export interface AutoSwipeRule {
  id: string
  match: string
  action: AutoSwipeAction
  createdAt: number
  updatedAt: number
  hits?: number
}

export interface InboxAutoTab {
  id: string
  emoji: string
  label: string
  isNoise?: boolean
  cardIds: string[]
}

export interface InboxVoiceProviderInfo {
  id: string
  label: string
  model: string
  brainModel?: string
  transport: string
  ready: boolean
  hasKey?: boolean
  status: string
  supportsVision: boolean
  costHint: string
  voices: string[]
  defaultVoice: string
}

export interface InboxVoiceSessionResponse {
  ok: boolean
  provider: string
  transport: 'webrtc-codex-live' | 'webrtc-openai-realtime' | string
  model: string
  brainModel?: string
  voice: string
  sdp?: string
  clientSecret?: string
  expiresAt?: number
}

export interface InboxVoiceResult {
  ok: boolean
  transcript: string
  spokenReply: string
  executed: Array<{ tool: string; label: string; count?: number; cardId?: string; sessionId?: string; tabId?: string }>
  undoIds: string[]
  openCardId: string | null
  switchTabId?: string | null
  usedVision?: boolean
  brain?: string
}

export interface InboxRouteResult {
  ok: boolean
  mode: 'existing' | 'new'
  targetSessionId: string
  targetTitle: string
  targetAgent: string
  text: string
  confidence: number
  rerouteSupported: boolean
  candidates: InboxRouteCandidate[]
}

// Unified Inbox
export const fetchInbox = (archived = false) =>
  req<{ cards: InboxCard[]; unread: number; actionCount?: number; counts?: InboxCounts }>(`/api/inbox${archived ? '?archived=1' : ''}`)
export const replyInbox = (id: string, text: string, keepOpen = false) =>
  post<{ ok: boolean; sessionId: string; card: InboxCard }>(`/api/inbox/${encodeURIComponent(id)}/reply`, { text, keepOpen })
export const markInbox = (id: string, patch: { unread?: boolean; archived?: boolean; snoozedUntil?: number | null }) =>
  post<InboxCard>(`/api/inbox/${encodeURIComponent(id)}/mark`, patch)
export const bulkMarkInbox = (body: { ids?: string[]; scope?: 'updates' | 'older_than' | 'source' | 'all_active'; olderThanHours?: number; source?: string; patch?: { unread?: boolean; archived?: boolean; snoozedUntil?: number | null } }) =>
  post<{ ok: boolean; count: number; ids: string[]; unread: number; actionCount: number; counts: InboxCounts }>('/api/inbox/bulk', body)
export const huhAllInbox = (body: { ids?: string[]; limit?: number } = {}) =>
  post<{ ok: boolean; count: number; results: Array<{ id: string; sessionId: string; title: string; agent: string; sent?: string; ok: boolean; error?: string }> }>('/api/inbox/huh-all', body)
export const routeInboxMessage = (text: string, preferredAgent = 'omp') =>
  post<InboxRouteResult>('/api/inbox/route', { text, preferredAgent })
export const rerouteInboxTurn = (body: { fromSessionId: string; toSessionId?: string | null; text: string; spawnNew?: boolean }) =>
  post<{ ok: boolean; fromSessionId: string; toSessionId: string; targetTitle: string; targetAgent: string; rerouteSupported: boolean }>('/api/inbox/reroute', body)
export const moveInboxToList = (id: string, bucket: 'read' | 'buy' | 'watch') =>
  post<{ ok: boolean; bucket: string; card: InboxCard }>(`/api/inbox/${encodeURIComponent(id)}/list`, { bucket })
export const fetchAutoSwipeRules = () => req<{ rules: AutoSwipeRule[] }>('/api/inbox/autoswipe')
export const addAutoSwipeRule = (body: { match: string; action: AutoSwipeAction; applyExisting?: boolean }) =>
  post<{ rule: AutoSwipeRule; appliedCount: number; rules: AutoSwipeRule[] }>('/api/inbox/autoswipe', body)
export const deleteAutoSwipeRule = (id: string) =>
  req<{ ok: boolean; rules: AutoSwipeRule[] }>(`/api/inbox/autoswipe/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const fetchInboxTabs = (refresh = false) =>
  req<{ tabs: InboxAutoTab[]; source: string; count: number }>(`/api/inbox/tabs${refresh ? '?refresh=1' : ''}`)
export const fetchInboxVoiceProviders = () =>
  req<{ defaultProvider: string; providers: InboxVoiceProviderInfo[] }>('/api/inbox/voice/providers')
export const startInboxVoiceSession = (body: { provider: string; sdp?: string; voice?: string; contextSummary?: string }) =>
  post<InboxVoiceSessionResponse>('/api/inbox/voice/session', body)
export const sendInboxVoiceCommand = (body: {
  text: string
  selectedCardId?: string | null
  activeTab?: string | null
  visibleCardIds?: string[]
  screenImage?: string | null
}) => post<InboxVoiceResult>('/api/inbox/voice-command', body)
export const fetchInboxCopilotStatus = () =>
  req<InboxCopilotStatus>('/api/inbox/copilot/status')
export const runInboxCopilot = (body: { force?: boolean; limit?: number } = {}) =>
  post<InboxCopilotStatus & { ok: boolean; started: boolean }>('/api/inbox/copilot/run', body)
export const sendInboxCopilotFeedback = (body: {
  cardId: string
  cardTitle: string
  suggestedAction: string
  userAction: string
  accepted: boolean
}) => post<{ ok: boolean }>('/api/inbox/copilot/feedback', body)
export const clearInboxForChat = (sessionId: string) =>
  post<{ ok: boolean; cleared: number; ids: string[] }>(`/api/inbox/session/${encodeURIComponent(sessionId)}/clear`, {})
