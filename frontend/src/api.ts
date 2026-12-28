import { apiUrl } from './lib/path'
import { MediaHttpError, retryMediaOperation } from './lib/mediaRetry'

export interface AgentInfo {
  id: string
  label: string
  color: string
  available: boolean
}

export interface AutopilotState {
  enabled: boolean
  generation: number
  status: string
  iteration: number
  objective: string
  reason: string | null
}

export interface NestedSidecar {
  id: string
  peers: Array<{ sessionId: string; role: string; agent?: string; title?: string; updatedAt?: string; ephemeral?: boolean }>
}

export interface SessionItem {
  id: string
  agent: string
  title: string
  cwd: string
  updatedAt: string
  isActive: boolean
  hasTmux?: boolean
  hasFrontPage: boolean
  autopilot: AutopilotState | null
  isSidecarPeer?: boolean
  automated?: boolean
  archived?: boolean
  sidecars?: NestedSidecar[]
  match?: { messageId?: string | null; snippet: Array<{ text: string; match: boolean }>; count: number } | null
}

export interface ChatModel {
  model: string
  effort?: string
  source: 'terminal' | 'session' | 'last' | 'selected'
}

export interface ContentBlock {
  type: 'text' | 'thinking' | 'tool_use' | 'tool_result'
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: Record<string, any>
  intent?: string
  tool_use_id?: string
  deferredCursor?: number
  content?: any
  is_error?: boolean
  details?: any
}

export interface ChatMessage {
  uuid: string
  role: 'user' | 'assistant'
  timestamp?: string
  content: ContentBlock[]
  turnEnd?: boolean
  phase?: 'commentary'
  delivery?: 'sent' | 'delivered'
  afterUuid?: string
  streamCursor?: number
}

export interface MessagesResponse {
  messages: ChatMessage[]
  hasMore: boolean
  cursor: number
  olderCursor?: number
  nextBefore: number
  working?: boolean
  activeToolIntent?: string | null
  workingSince?: number | null
}

export interface ChatLink {
  label: string
  target: string
  kind: 'file' | 'web'
  front?: boolean
  auto?: boolean
  mtimeMs?: number
  missing?: boolean
}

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

export interface SidecarGroup {
  id: string
  members: Array<{ sessionId: string; role: string; agent?: string; spawned: boolean }>
  task: string
  status: string
  seq: number
  createdAt: number
}

export interface SidecarMessage {
  ts: number
  seq: number
  from: string
  to: string
  text: string
}

export interface QuickLink {
  label: string
  url: string
}

export interface BriefItem {
  id: string
  bucket: 'read' | 'buy' | 'watch'
  status: 'open' | 'archived'
  title: string
  url: string
  summary: string
  takeaways: string[]
  note: string
  price: string | null
  source: string
  chatId: string | null
  createdAt: number
  updatedAt: number
}

export interface BriefCounts {
  read: number
  buy: number
  watch: number
  archived: number
  totalOpen: number
}

export interface PinMeta {
  pinned: boolean
  openPage?: boolean
  at: number
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), init)
  if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
    throw new Error('Sign in to Feather again. Your message has not been confirmed.')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  if (data === null && res.status !== 204) throw new Error('Invalid response from Feather')
  return data as T
}

const post = <T>(path: string, body?: any, headers?: Record<string, string>, signal?: AbortSignal) =>
  req<T>(path, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
    body: body === undefined ? '{}' : JSON.stringify(body),
  })

export const fetchHealth = () => req<{ status: string; version: string; uptime: number; capabilities?: Record<string, boolean> }>('/api/health')
export const fetchAgents = () => req<{ agents: AgentInfo[]; defaultAgent: string }>('/api/agents')
export const fetchChatModels = (ids: string[], signal: AbortSignal) =>
  req<{ models: Record<string, ChatModel> }>('/api/session-models?ids='+ids.join(','), { signal, cache:'no-store' })
export const fetchSession = (id: string, signal?: AbortSignal) =>
  req<{ sessions: SessionItem[] }>(`/api/sessions?id=${encodeURIComponent(id)}`, { signal })
export const fetchSessions = (q = '', limit = 300, { includeArchived = false, signal }: { includeArchived?: boolean; signal?: AbortSignal } = {}) =>
  req<{ sessions: SessionItem[] }>(
    `/api/sessions?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}${includeArchived ? '&includeArchived=1' : ''}`,
    { signal },
  )
export const createChat = (body: { agent?: string; name?: string; title?: string; cwd?: string; prompt?: string; model?: string; requestId?: string }) =>
  post<{ id: string; cwd: string; agent: string; title: string; fromPool?: boolean }>('/api/chats', body)
export async function fetchMessages(id: string, signal: AbortSignal, {
  limit = 120, before = 0, end, compact = true,
}: { limit?: number; before?: number; end?: number; compact?: boolean } = {}) {
  const query = new URLSearchParams({ limit: String(limit), before: String(before) })
  if (compact) query.set('view', 'chat')
  if (end !== undefined) query.set('end', String(end))
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (signal.aborted) cancel()
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 15_000)
  try {
    const data = await req<MessagesResponse>(`/api/sessions/${encodeURIComponent(id)}/messages?${query}`,
      { signal: controller.signal, cache: 'no-store' })
    if (!Array.isArray(data.messages) || !Number.isSafeInteger(data.cursor) || data.cursor < 0 ||
      typeof data.hasMore !== 'boolean' || !Number.isSafeInteger(data.nextBefore) ||
      (end !== undefined && data.cursor !== end)) throw new Error('Invalid or expired message page')
    return data
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

export async function fetchToolResult(id: string, block: ContentBlock, signal: AbortSignal) {
  const end = block.deferredCursor
  if (!end || !block.tool_use_id) throw new Error('Missing output reference')
  const page = await fetchMessages(id, signal, { limit: 1, end, compact: false })
  const result = page.messages[0]?.content.find(b => b.type === 'tool_result' && b.tool_use_id === block.tool_use_id)
  if (!result) throw new Error('Output is no longer available at this position')
  return result
}
export const sendMessage = (id: string, text: string, messageId?: string) =>
  post<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/send`, { text },
    messageId ? { 'X-Feather-Message-ID': messageId } : undefined,
    messageId?.startsWith('quick-') ? AbortSignal.timeout(45_000) : undefined)
export const resumeChat = (id: string) => post(`/api/sessions/${encodeURIComponent(id)}/resume`)
export const interruptChat = (id: string) => post(`/api/sessions/${encodeURIComponent(id)}/interrupt`)
export const renameChat = (id: string, title: string) => post(`/api/sessions/${encodeURIComponent(id)}/rename`, { title })
export const deleteChat = (id: string) => post(`/api/sessions/${encodeURIComponent(id)}/delete`)
export const unarchiveChat = (id: string) => post(`/api/sessions/${encodeURIComponent(id)}/unarchive`)
export const setAutopilot = (id: string, enabled: boolean, objective?: string) =>
  post<AutopilotState>(`/api/sessions/${encodeURIComponent(id)}/autopilot`, { enabled, objective })
export const sendKeys = (id: string, keys: string[]) => post(`/api/sessions/${encodeURIComponent(id)}/keys`, { keys })
export const fetchScreenText = (id: string, lines = 2000) =>
  req<{ text: string }>(`/api/sessions/${encodeURIComponent(id)}/screen?lines=${lines}`)
export const fetchShellScreenText = (lines = 2000) =>
  req<{ text: string }>(`/api/shell/screen?lines=${lines}`)
export const fetchDiff = (id: string, opts?: { signal?: AbortSignal }) =>
  req<{ isGit: boolean; root?: string; files: Array<{ status: string; path: string }>; diff: string }>(`/api/sessions/${encodeURIComponent(id)}/diff`, { signal: opts?.signal })

// Links & Front Page
export const fetchChatLinks = (id: string, opts?: { signal?: AbortSignal }) =>
  req<{ links: ChatLink[] }>(`/api/chats/${encodeURIComponent(id)}/links`, { signal: opts?.signal })
export const addChatLink = (id: string, body: { label?: string; target: string; front?: boolean }) =>
  post<{ links: ChatLink[] }>(`/api/chats/${encodeURIComponent(id)}/links/add`, body)
export const removeChatLink = (id: string, target: string) =>
  post<{ links: ChatLink[] }>(`/api/chats/${encodeURIComponent(id)}/links/remove`, { target })
export const reorderChatLinks = (id: string, targets: string[]) =>
  post<{ links: ChatLink[] }>(`/api/chats/${encodeURIComponent(id)}/links/order`, { targets })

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

// Sidecars
export const fetchSidecars = () => req<{ groups: SidecarGroup[] }>('/api/sidecar')
export const fetchSidecar = (id: string) => req<{ group: SidecarGroup; thread: SidecarMessage[] }>(`/api/sidecar/${encodeURIComponent(id)}`)
export const createSidecar = (body: { driverSessionId: string; cwd?: string; agent: string; task?: string; peers?: Array<{ role: string; agent: string; task?: string }> }) =>
  post<{ group: SidecarGroup }>('/api/sidecar', body)
export const addSidecarPeer = (groupId: string, body: { role: string; agent: string; cwd?: string; task?: string }) =>
  post(`/api/sidecar/${encodeURIComponent(groupId)}/peers`, body)
export const postSidecar = (groupId: string, to: string, text: string, from = 'driver') =>
  post(`/api/sidecar/${encodeURIComponent(groupId)}/post`, { from, to, text })
export const removeSidecarPeer = (groupId: string, role: string) => post(`/api/sidecar/${encodeURIComponent(groupId)}/peers/${encodeURIComponent(role)}/delete`)
export const deleteSidecar = (groupId: string) => post(`/api/sidecar/${encodeURIComponent(groupId)}/delete`)

// Wiki, Files, Scheduler, Costs, Quick Links, Pins
export const fetchWikiList = () => req<{ pages: Array<{ page: string; title: string; size: number; mtimeMs?: number; updatedAt: string; stale?: boolean }> }>('/api/wiki')
export const fetchWikiPage = (page: string) => req<{ page: string; content: string; mtimeMs?: number; updatedAt: string; stale?: boolean }>(`/api/wiki/page?page=${encodeURIComponent(page)}`)
export const saveWikiPage = (page: string, content: string) => post('/api/wiki/page', { page, content })
export const deleteWikiPage = (page: string) => req<{ ok: boolean; deleted: string }>(`/api/wiki/page?page=${encodeURIComponent(page)}`, { method: 'DELETE' })
export const searchWiki = (q: string) => req<{ results: Array<{ page: string; title: string; snippet: Array<{ text: string; match: boolean }> }> }>(`/api/wiki/search?q=${encodeURIComponent(q)}`)
export const fetchWikiHistory = (page?: string) => req<{ commits: Array<{ hash: string; at: string; subject: string }> }>(`/api/wiki/history${page ? `?page=${encodeURIComponent(page)}` : ''}`)
export const consolidateMemory = (force = false) => post<{ ok: boolean; extractedCount?: number; consolidated?: boolean; rawCount?: number }>('/api/memory/consolidate', { force })

export const fetchFiles = (dir?: string, hidden = false) =>
  req<{ dir: string; parent: string; entries: Array<{ name: string; path: string; type: 'dir' | 'file'; size: number; mtime: number }> }>(
    `/api/files?${[dir ? `dir=${encodeURIComponent(dir)}` : '', hidden ? 'hidden=1' : ''].filter(Boolean).join('&')}`,
  )
export const deleteFile = (targetPath: string) => req<{ ok: boolean }>(`/api/file?path=${encodeURIComponent(targetPath)}`, { method: 'DELETE' })

export const fetchScheduler = () => req<{ rules: any[]; runs: any[] }>('/api/scheduler')
export const saveRule = (rule: any) => post('/api/scheduler/rules', rule)
export const runRule = (id: string) => post(`/api/scheduler/rules/${encodeURIComponent(id)}/run`)
export const toggleRule = (id: string, enabled: boolean) => post(`/api/scheduler/rules/${encodeURIComponent(id)}/toggle`, { enabled })
export const deleteRule = (id: string) => req(`/api/scheduler/rules/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const stopAllAutopilot = () => post<{ ok: boolean; stopped: number }>('/api/scheduler/stop-all')
export const stopAutopilotChat = (id: string) => post(`/api/scheduler/chats/${encodeURIComponent(id)}/stop`)

export const fetchCodexQuota = () => req<CodexQuota>('/api/usage/codex')
export interface CodexQuota {
  windows: Array<{ name: string; utilization: number; resetsAt?: string | null }>
  observedAt?: string | null
  planType?: string | null
  creditBalance?: number | null
}
export const fetchClaudeLimits = () => req<any>('/api/usage/claude')
export const fetchUsage = (refresh = false, tz = 'America/New_York') =>
  req<any>(`/api/usage?tz=${encodeURIComponent(tz)}${refresh ? '&refresh=1' : ''}`)
export const fetchQuickLinks = () => req<QuickLink[]>('/api/quick-links')
export const saveQuickLinks = (links: QuickLink[]) => post('/api/quick-links', links)
export const fetchPins = () => req<Record<string, PinMeta>>('/api/chat-pins')
export const setPin = (id: string, pinned: boolean, openPage = false) => post<Record<string, PinMeta>>(`/api/chat-pins/${encodeURIComponent(id)}`, { pinned, openPage })

// Personal OS: Brief, Intake, Scratchpad, PREFS.md
export const fetchBrief = (bucket = 'all', status = 'open') =>
  req<{ items: BriefItem[]; counts: BriefCounts }>(`/api/brief?bucket=${encodeURIComponent(bucket)}&status=${encodeURIComponent(status)}`)
export const captureIntake = (body: { url?: string; text?: string; note?: string; bucket?: string; spawnChat?: boolean; notifyInbox?: boolean }) =>
  post<{ ok: boolean; item: BriefItem; chatId: string | null }>('/api/intake', body)
export const updateBriefItem = (id: string, patch: Partial<Pick<BriefItem, 'status' | 'bucket' | 'title' | 'summary' | 'note' | 'price'>>) =>
  post<{ item: BriefItem; counts: BriefCounts }>(`/api/brief/${encodeURIComponent(id)}`, patch)
export const deleteBriefItem = (id: string) =>
  req<{ ok: boolean; counts: BriefCounts }>(`/api/brief/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const discussBriefItem = (id: string, prompt = '') =>
  post<{ ok: boolean; item: BriefItem; session: { id: string } }>(`/api/brief/${encodeURIComponent(id)}/discuss`, { prompt })
export const fetchScratchpad = () => req<{ path: string; content: string }>('/api/brief/scratchpad')
export const saveScratchpad = (content: string) => post<{ path: string; bytes: number }>('/api/brief/scratchpad', { content })
export const fetchPrefs = () => req<{ path: string; content: string }>('/api/prefs')
export const savePrefs = (content: string) => post<{ path: string; bytes: number }>('/api/prefs', { content })
export const fetchIntakeConfig = () => req<{ token: string; publicUrl: string; localUrl: string }>('/api/intake/config')
export const rotateIntakeToken = () => post<{ token: string }>('/api/intake/rotate')

export interface BugReportPayload {
  title?: string
  note?: string
  screenshotPath?: string | null
  context?: Record<string, unknown>
  agent?: string
  requestId?: string
}

export const fileBugReport = (body: BugReportPayload) =>
  post<{ ok: boolean; session: { id: string; cwd: string; agent: string; title: string }; card: InboxCard }>('/api/bugs', body)

export async function uploadFile(
  file: File | Blob,
  name: string,
  uploadId: string,
  onAttempt?: (attempt: number) => void,
): Promise<{ path: string; url: string }> {
  return retryMediaOperation(async (attempt) => {
    onAttempt?.(attempt)
    const res = await fetch(apiUrl('/api/upload'), {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Filename': encodeURIComponent(name),
        'X-Upload-Id': uploadId,
      },
      body: file,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new MediaHttpError(res.status, data.error || `Upload HTTP ${res.status}`)
    if (typeof data.path !== 'string') throw new MediaHttpError(401, 'Upload incomplete. Sign in again.')
    return data
  })
}

export async function transcribeAudio(blob: Blob, onAttempt?: (attempt: number) => void, signal?: AbortSignal): Promise<string> {
  return retryMediaOperation(async (attempt) => {
    onAttempt?.(attempt)
    const res = await fetch(apiUrl('/api/transcribe'), {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm' },
      body: blob,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(120_000),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new MediaHttpError(res.status, data.error || `Transcribe HTTP ${res.status}`)
    return String(data.transcript ?? data.text ?? '').trim()
  }, signal ? { attempts: 1 } : undefined)
}
