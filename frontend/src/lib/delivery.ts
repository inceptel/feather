import type { ChatMessage } from '../api'

export const DEFAULT_MAX_BACKWARD_MS = 5_000         // whole-second transcript timestamps + minor clock skew
export const DEFAULT_MAX_FORWARD_MS = 30 * 60_000    // queued sends waiting on a long busy turn
export const DEFAULT_POST_TURN_GRACE_MS = 60_000     // grace after a completed turn for queued input pickup
export const DEFAULT_IDLE_GRACE_MS = 120_000         // grace when idle with zero transcript activity (e.g. cold boot)
export const DEFAULT_MAX_PENDING_AGE_MS = 30 * 60_000

export interface ReconcileOptions {
  maxBackwardMs?: number
  maxForwardMs?: number
  postTurnGraceMs?: number
  idleGraceMs?: number
  maxPendingAgeMs?: number
  nowMs?: number
  working?: boolean
}

export function isOptimisticMessage(msg: ChatMessage): boolean {
  return Boolean(msg.uuid?.startsWith('opt-'))
}

export function canonicalUserText(msg: ChatMessage): string {
  return (msg.content || [])
    .filter(b => b.type === 'text' && b.text)
    .map(b => b.text!)
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .replace(/<\/?pasted_content\b[^>]*>/gi, '')
    .trim()
}

function isRealUserTextMessage(msg: ChatMessage): boolean {
  return msg.role === 'user' && !isOptimisticMessage(msg) && canonicalUserText(msg).length > 0
}

function isCompletedAssistantTurn(msg: ChatMessage): boolean {
  if (msg.role !== 'assistant') return false
  if (msg.turnEnd) return true
  const blocks = msg.content || []
  const hasText = blocks.some(b => b?.type === 'text' && b.text?.trim())
  const hasTool = blocks.some(b => b?.type === 'tool_use' || b?.type === 'tool_result')
  return hasText && !hasTool
}

export function deriveTranscriptWorking(messages: ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (isOptimisticMessage(m)) continue
    if (m.turnEnd) return false
    if (m.role === 'user') return true
    const blocks = m.content || []
    if (blocks.some(b => b?.type === 'tool_use')) return true
    if (blocks.some(b => b?.type === 'text' && b.text?.trim())) return false
    return true
  }
  return false
}

function parseMs(ts?: string): number | null {
  if (!ts) return null
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : null
}

function withinMatchWindow(optMs: number | null, incomingMs: number | null, maxBackwardMs: number, maxForwardMs: number): boolean {
  if (optMs === null || incomingMs === null) return true
  const delta = incomingMs - optMs
  return delta >= -maxBackwardMs && delta <= maxForwardMs
}

// Advance past a line-break separator between coalesced messages (must contain at least one '\n').
function skipLineBreak(text: string, pos: number): number {
  let i = pos
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++
  if (i >= text.length || text[i] !== '\n') return -1
  while (i < text.length && (text[i] === '\n' || text[i] === ' ' || text[i] === '\t')) i++
  return i
}

interface PendingCandidate {
  idx: number
  text: string
  ms: number | null
}

// Match an incoming transcript user message to either one exact pending bubble or a coalesced
// sequence of 2+ pending bubbles joined by line breaks (as agy does for queued inputs).
function matchPendingToIncoming(
  incomingText: string,
  incomingMs: number | null,
  candidates: PendingCandidate[],
  maxBackwardMs: number,
  maxForwardMs: number,
): number[] {
  if (!incomingText) return []
  const eligible = candidates.filter(c =>
    c.text.length > 0 && withinMatchWindow(c.ms, incomingMs, maxBackwardMs, maxForwardMs),
  )
  if (!eligible.length) return []

  // 1. Exact 1-to-1 match (FIFO earliest eligible pending message)
  for (const c of eligible) {
    if (c.text === incomingText) return [c.idx]
  }

  // 2. Coalesced multi-message match (only when incoming contains line breaks and >= 2 candidates exist)
  if (eligible.length < 2 || !incomingText.includes('\n')) return []

  // 2a. Contiguous FIFO run (covers full and partial coalescing)
  for (let start = 0; start < eligible.length; start++) {
    let pos = 0
    const matched: number[] = []
    for (let i = start; i < eligible.length; i++) {
      const t = eligible[i].text
      if (!incomingText.startsWith(t, pos)) break
      matched.push(eligible[i].idx)
      const after = pos + t.length
      if (after === incomingText.length) {
        if (matched.length >= 2) return matched
        break
      }
      const nextPos = skipLineBreak(incomingText, after)
      if (nextPos < 0) break
      pos = nextPos
    }
  }

  // 2b. Ordered subsequence fallback (e.g. a swallowed slash command sat between two coalesced sends)
  const failed = new Set<string>()
  const dfs = (pos: number, startIdx: number, acc: number[]): number[] | null => {
    if (pos === incomingText.length) return acc.length >= 2 ? acc : null
    const key = `${pos}:${startIdx}`
    if (failed.has(key)) return null
    for (let i = startIdx; i < eligible.length; i++) {
      const t = eligible[i].text
      if (!incomingText.startsWith(t, pos)) continue
      const after = pos + t.length
      if (after === incomingText.length) {
        if (acc.length + 1 >= 2) return [...acc, eligible[i].idx]
        continue
      }
      const nextPos = skipLineBreak(incomingText, after)
      if (nextPos < 0) continue
      const found = dfs(nextPos, i + 1, [...acc, eligible[i].idx])
      if (found) return found
    }
    failed.add(key)
    return null
  }
  return dfs(0, 0, []) || []
}

function insertBeforeTrailingOptimistic(list: ChatMessage[], msg: ChatMessage): ChatMessage[] {
  let cut = list.length
  while (cut > 0 && isOptimisticMessage(list[cut - 1])) cut--
  if (cut === list.length) return [...list, msg]
  return [...list.slice(0, cut), msg, ...list.slice(cut)]
}

function lastCompletedTurnMs(messages: ChatMessage[]): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (isOptimisticMessage(m)) continue
    if (isCompletedAssistantTurn(m)) return parseMs(m.timestamp)
  }
  return null
}

function pendingExpireAtMs(
  p: ChatMessage,
  ctx: {
    transcriptWorking: boolean
    lastTurnEndMs: number | null
    maxBackwardMs: number
    postTurnGraceMs: number
    idleGraceMs: number
    maxPendingAgeMs: number
  },
): number | null {
  const optMs = parseMs(p.timestamp)
  if (optMs === null) return null
  let expireAt = optMs + ctx.maxPendingAgeMs
  if (!ctx.transcriptWorking) {
    if (ctx.lastTurnEndMs !== null && ctx.lastTurnEndMs >= optMs - ctx.maxBackwardMs) {
      expireAt = Math.min(expireAt, Math.max(ctx.lastTurnEndMs, optMs) + ctx.postTurnGraceMs)
    } else {
      expireAt = Math.min(expireAt, optMs + ctx.idleGraceMs)
    }
  }
  return expireAt
}

function resolveStaleContext(messages: ChatMessage[], opts: ReconcileOptions) {
  return {
    transcriptWorking: opts.working ?? deriveTranscriptWorking(messages),
    lastTurnEndMs: lastCompletedTurnMs(messages),
    maxBackwardMs: opts.maxBackwardMs ?? DEFAULT_MAX_BACKWARD_MS,
    postTurnGraceMs: opts.postTurnGraceMs ?? DEFAULT_POST_TURN_GRACE_MS,
    idleGraceMs: opts.idleGraceMs ?? DEFAULT_IDLE_GRACE_MS,
    maxPendingAgeMs: opts.maxPendingAgeMs ?? DEFAULT_MAX_PENDING_AGE_MS,
    nowMs: opts.nowMs ?? Date.now(),
  }
}

export function pruneStalePending(messages: ChatMessage[], opts: ReconcileOptions = {}): ChatMessage[] {
  if (!messages.some(isOptimisticMessage)) return messages
  const ctx = resolveStaleContext(messages, opts)
  let changed = false
  const out = messages.filter(m => {
    if (!isOptimisticMessage(m)) return true
    const exp = pendingExpireAtMs(m, ctx)
    if (exp !== null && ctx.nowMs >= exp) { changed = true; return false }
    return true
  })
  return changed ? out : messages
}

export function nextPendingExpiryMs(messages: ChatMessage[], opts: ReconcileOptions = {}): number | null {
  const ctx = resolveStaleContext(messages, opts)
  let soonest: number | null = null
  for (const m of messages) {
    if (!isOptimisticMessage(m)) continue
    const exp = pendingExpireAtMs(m, ctx)
    if (exp === null) continue
    const rem = Math.max(0, exp - ctx.nowMs)
    if (soonest === null || rem < soonest) soonest = rem
  }
  return soonest
}

// A snapshot must not drop a message the user sent while it was loading (not yet in the transcript),
// must reconcile coalesced or long-delayed user inputs, and must prune stale pending bubbles.
export function mergeSnapshotWithPending(
  snapshot: ChatMessage[],
  pending: ChatMessage[],
  opts: ReconcileOptions = {},
): ChatMessage[] {
  if (!pending.length) return snapshot
  const maxBackwardMs = opts.maxBackwardMs ?? DEFAULT_MAX_BACKWARD_MS
  const maxForwardMs = opts.maxForwardMs ?? DEFAULT_MAX_FORWARD_MS
  const uuidIndex = new Map<string, number>()
  for (let i = 0; i < snapshot.length; i++) {
    if (snapshot[i].uuid) uuidIndex.set(snapshot[i].uuid, i)
  }

  const meta = pending.map((p, idx) => ({
    idx,
    text: canonicalUserText(p),
    ms: parseMs(p.timestamp),
    minIdx: p.afterUuid && uuidIndex.has(p.afterUuid) ? uuidIndex.get(p.afterUuid)! + 1 : 0,
  }))
  const consumed = new Set<number>()
  const usedSnapshot = new Set<number>()

  const runPass = (passBackwardMs: number) => {
    for (let si = 0; si < snapshot.length; si++) {
      if (usedSnapshot.has(si)) continue
      const m = snapshot[si]
      if (!isRealUserTextMessage(m)) continue
      const eligible = meta.filter(c => !consumed.has(c.idx) && si >= c.minIdx)
      if (!eligible.length) continue
      const matched = matchPendingToIncoming(
        canonicalUserText(m),
        parseMs(m.timestamp),
        eligible,
        passBackwardMs,
        maxForwardMs,
      )
      if (matched.length > 0) {
        usedSnapshot.add(si)
        const maxMatched = Math.max(...matched)
        for (const c of eligible) {
          if (c.idx <= maxMatched) consumed.add(c.idx)
        }
      }
    }
  }

  // Pass 1: forward matches + whole-second timestamp rounding (avoids falsely matching older repeats).
  runPass(Math.min(maxBackwardMs, 1_500))
  // Pass 2: wider backward clock-skew fallback for any remaining pending items.
  if (consumed.size < pending.length && maxBackwardMs > 1_500) runPass(maxBackwardMs)

  const ctx = resolveStaleContext(snapshot, opts)
  const kept: ChatMessage[] = []
  for (let i = 0; i < pending.length; i++) {
    if (consumed.has(i)) continue
    const exp = pendingExpireAtMs(pending[i], ctx)
    if (exp !== null && ctx.nowMs >= exp) continue
    kept.push(pending[i])
  }
  return kept.length ? [...snapshot, ...kept] : snapshot
}

export function reconcileIncomingMessage(
  prev: ChatMessage[],
  incoming: ChatMessage,
  opts: ReconcileOptions = {},
): ChatMessage[] {
  if (incoming.uuid && prev.some(m => messageKey(m) === messageKey(incoming))) return prev

  const maxBackwardMs = opts.maxBackwardMs ?? DEFAULT_MAX_BACKWARD_MS
  const maxForwardMs = opts.maxForwardMs ?? DEFAULT_MAX_FORWARD_MS

  if (incoming.role === 'user') {
    const incomingText = canonicalUserText(incoming)
    if (!incomingText) {
      // Tool result (role='user' with tool_result block only): keep real transcript messages ahead of trailing opt-*.
      return insertBeforeTrailingOptimistic(prev, incoming)
    }
    const candidates: PendingCandidate[] = []
    for (let i = 0; i < prev.length; i++) {
      if (isOptimisticMessage(prev[i])) {
        candidates.push({ idx: i, text: canonicalUserText(prev[i]), ms: parseMs(prev[i].timestamp) })
      }
    }
    const matched = matchPendingToIncoming(
      incomingText,
      parseMs(incoming.timestamp),
      candidates,
      maxBackwardMs,
      maxForwardMs,
    )
    const delivered: ChatMessage = { ...incoming, delivery: 'delivered' }
    if (matched.length > 0) {
      const maxMatchedIdx = Math.max(...matched)
      const remaining = prev.filter((m, i) => !(isOptimisticMessage(m) && i <= maxMatchedIdx))
      return insertBeforeTrailingOptimistic(remaining, delivered)
    }
    return insertBeforeTrailingOptimistic(prev, delivered)
  }

  return insertBeforeTrailingOptimistic(prev, incoming)
}

// Codex reuses the call ID for the assistant call and its user-role result.
// A page boundary or live replay can put them in different batches.
function messageKey(msg: ChatMessage): string {
  return `${msg.role}:${msg.uuid}`
}

export function prependHistory(older: ChatMessage[], current: ChatMessage[]): ChatMessage[] {
  const seen = new Set(current.map(messageKey))
  return [...older.filter(m => !seen.has(messageKey(m))), ...current]
}
export function mergeChatPage(previous: ChatMessage[], page: ChatMessage[], hasMore: boolean, later: ChatMessage[]) {
  const undelivered = (m: ChatMessage) => m.delivery === 'sent'
  const anchor = hasMore && page.length
    ? previous.findIndex(m => messageKey(m) === messageKey(page[0]))
    : -1
  const prefix = anchor > 0 ? previous.slice(0, anchor).filter(m => !undelivered(m)) : []
  const fresh = page.map(m => m.role === 'user' ? { ...m, delivery: 'delivered' as const } : m)
  let messages = mergeSnapshotWithPending([...prefix, ...fresh], previous.filter(undelivered))
  for (const msg of later) messages = reconcileIncomingMessage(messages, msg)
  return { messages, keptOlder: prefix.length > 0 }
}
