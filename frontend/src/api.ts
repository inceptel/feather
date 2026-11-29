import { apiUrl } from './lib/path'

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
  match?: { snippet: Array<{ text: string; match: boolean }>; count: number } | null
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
  content?: any
  is_error?: boolean
}

export interface ChatMessage {
  uuid: string
  role: 'user' | 'assistant'
  timestamp?: string
  content: ContentBlock[]
  turnEnd?: boolean
  delivery?: 'sent' | 'delivered'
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

export interface InboxCard {
  id: string
  kind: 'needs_you' | 'update' | 'digest'
  sessionId: string | null
  agent?: string
  chatTitle: string
  headline: string
  summary: string
  question: string | null
  rawText?: string
  unread: boolean
  archived: boolean
  updatedAt: number
  lastReply?: { text: string; at: number }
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

export interface PinMeta {
  pinned: boolean
  openPage?: boolean
  at: number
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data as T
}

const post = <T>(path: string, body?: any, headers?: Record<string, string>) =>
  req<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
    body: body === undefined ? '{}' : JSON.stringify(body),
  })

export const fetchAgents = () => req<{ agents: AgentInfo[]; defaultAgent: string }>('/api/agents')
export const fetchSessions = (q = '', limit = 120) =>
  req<{ sessions: SessionItem[] }>(`/api/sessions?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}`)
export const createChat = (body: { agent?: string; name?: string; cwd?: string; prompt?: string; model?: string }) =>
  post<{ id: string; cwd: string; agent: string; title: string }>('/api/chats', body)
export const fetchMessages = (id: string, limit = 120, before = 0) =>
  req<{ messages: ChatMessage[]; hasMore: boolean; cursor: number; nextBefore: number }>(`/api/sessions/${id}/messages?limit=${limit}&before=${before}`)
export const sendMessage = (id: string, text: string, messageId?: string) =>
  post<{ ok: boolean }>(`/api/sessions/${id}/send`, { text }, messageId ? { 'X-Feather-Message-ID': messageId } : undefined)
export const resumeChat = (id: string) => post('/api/sessions/' + id + '/resume')
export const interruptChat = (id: string) => post('/api/sessions/' + id + '/interrupt')
export const renameChat = (id: string, title: string) => post('/api/sessions/' + id + '/rename', { title })
export const deleteChat = (id: string) => post('/api/sessions/' + id + '/delete')
export const setAutopilot = (id: string, enabled: boolean, objective?: string) =>
  post<AutopilotState>(`/api/sessions/${id}/autopilot`, { enabled, objective })
export const sendKeys = (id: string, keys: string[]) => post(`/api/sessions/${id}/keys`, { keys })
export const fetchDiff = (id: string) => req<{ isGit: boolean; root?: string; files: Array<{ status: string; path: string }>; diff: string }>(`/api/sessions/${id}/diff`)

// Links & Front Page
export const fetchChatLinks = (id: string) => req<{ links: ChatLink[] }>(`/api/chats/${id}/links`)
export const addChatLink = (id: string, body: { label?: string; target: string; front?: boolean }) =>
  post<{ links: ChatLink[] }>(`/api/chats/${id}/links/add`, body)
export const removeChatLink = (id: string, target: string) =>
  post<{ links: ChatLink[] }>(`/api/chats/${id}/links/remove`, { target })
export const reorderChatLinks = (id: string, targets: string[]) =>
  post<{ links: ChatLink[] }>(`/api/chats/${id}/links/order`, { targets })

// Unified Inbox
export const fetchInbox = (archived = false) => req<{ cards: InboxCard[]; unread: number }>(`/api/inbox${archived ? '?archived=1' : ''}`)
export const replyInbox = (id: string, text: string) => post<{ ok: boolean; sessionId: string; card: InboxCard }>(`/api/inbox/${id}/reply`, { text })
export const markInbox = (id: string, patch: { unread?: boolean; archived?: boolean }) => post<InboxCard>(`/api/inbox/${id}/mark`, patch)

// Sidecars
export const fetchSidecars = () => req<{ groups: SidecarGroup[] }>('/api/sidecar')
export const fetchSidecar = (id: string) => req<{ group: SidecarGroup; thread: SidecarMessage[] }>(`/api/sidecar/${id}`)
export const createSidecar = (body: { driverSessionId: string; cwd?: string; agent: string; task?: string; peers?: Array<{ role: string; agent: string; task?: string }> }) =>
  post<{ group: SidecarGroup }>('/api/sidecar', body)
export const addSidecarPeer = (groupId: string, body: { role: string; agent: string; cwd?: string; task?: string }) =>
  post(`/api/sidecar/${groupId}/peers`, body)
export const postSidecar = (groupId: string, to: string, text: string, from = 'driver') =>
  post(`/api/sidecar/${groupId}/post`, { from, to, text })
export const removeSidecarPeer = (groupId: string, role: string) => post(`/api/sidecar/${groupId}/peers/${encodeURIComponent(role)}/delete`)
export const deleteSidecar = (groupId: string) => post(`/api/sidecar/${groupId}/delete`)

// Wiki, Files, Scheduler, Costs, Quick Links, Pins
export const fetchWikiList = () => req<{ pages: Array<{ page: string; title: string; size: number; updatedAt: string }> }>('/api/wiki')
export const fetchWikiPage = (page: string) => req<{ page: string; content: string; updatedAt: string }>(`/api/wiki/page?page=${encodeURIComponent(page)}`)
export const saveWikiPage = (page: string, content: string) => post('/api/wiki/page', { page, content })
export const searchWiki = (q: string) => req<{ results: Array<{ page: string; title: string; snippet: Array<{ text: string; match: boolean }> }> }>(`/api/wiki/search?q=${encodeURIComponent(q)}`)
export const fetchWikiHistory = (page?: string) => req<{ commits: Array<{ hash: string; at: string; subject: string }> }>(`/api/wiki/history${page ? `?page=${encodeURIComponent(page)}` : ''}`)
export const consolidateMemory = (force = false) => post<{ ok: boolean; extractedCount?: number; consolidated?: boolean; rawCount?: number }>('/api/memory/consolidate', { force })

export const fetchFiles = (dir?: string) => req<{ dir: string; parent: string; entries: Array<{ name: string; path: string; type: 'dir' | 'file'; size: number; mtime: number }> }>(`/api/files${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`)

export const fetchScheduler = () => req<{ rules: any[]; runs: any[] }>('/api/scheduler')
export const saveRule = (rule: any) => post('/api/scheduler/rules', rule)
export const runRule = (id: string) => post(`/api/scheduler/rules/${encodeURIComponent(id)}/run`)
export const toggleRule = (id: string, enabled: boolean) => post(`/api/scheduler/rules/${encodeURIComponent(id)}/toggle`, { enabled })
export const deleteRule = (id: string) => req(`/api/scheduler/rules/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const fetchUsage = (refresh = false) => req<any>(`/api/usage${refresh ? '?refresh=1' : ''}`)
export const fetchQuickLinks = () => req<QuickLink[]>('/api/quick-links')
export const saveQuickLinks = (links: QuickLink[]) => post('/api/quick-links', links)
export const fetchPins = () => req<Record<string, PinMeta>>('/api/chat-pins')
export const setPin = (id: string, pinned: boolean, openPage = false) => post<Record<string, PinMeta>>(`/api/chat-pins/${id}`, { pinned, openPage })
export const fetchStarred = () => req<Record<string, string[]>>('/api/starred')
export const saveStarred = (data: Record<string, string[]>) => post('/api/starred', data)

export async function uploadFile(file: File | Blob, name: string, uploadId: string): Promise<{ path: string; url: string }> {
  const res = await fetch(apiUrl('/api/upload'), {
    method: 'POST',
    headers: { 'X-Filename': encodeURIComponent(name), 'X-Upload-Id': uploadId },
    body: file,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Upload HTTP ${res.status}`)
  return data
}

export async function transcribeAudio(blob: Blob): Promise<string> {
  const res = await fetch(apiUrl('/api/transcribe'), {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'audio/webm' },
    body: blob,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Transcribe HTTP ${res.status}`)
  return data.text || ''
}
