import type { ChatMessage } from '../api'

// Codex reuses the call ID for the assistant call and its user-role result.
// A page boundary or live replay can put them in different batches.
function messageKey(msg: ChatMessage): string {
  return `${msg.role}:${msg.uuid}`
}

export function prependHistory(older: ChatMessage[], current: ChatMessage[]): ChatMessage[] {
  const seen = new Set(current.map(messageKey))
  return [...older.filter(m => !seen.has(messageKey(m))), ...current]
}

function canonicalUserText(msg: ChatMessage): string {
  return (msg.content || [])
    .filter(b => b.type === 'text' && b.text)
    .map(b => b.text!)
    .join('\n')
    .replace(/<\/?pasted_content\b[^>]*>/gi, '')
    .trim()
}

// A snapshot must not drop a message the user sent while it was loading (not yet in the transcript).
export function mergeSnapshotWithPending(snapshot: ChatMessage[], pending: ChatMessage[], maxAgeMs = 60_000): ChatMessage[] {
  let out = snapshot
  for (const p of pending) {
    const text = canonicalUserText(p)
    const at = Date.parse(p.timestamp || '') || Date.now()
    const landed = snapshot.some(m => m.role === 'user' && canonicalUserText(m) === text
      && Math.abs((Date.parse(m.timestamp || '') || at) - at) <= maxAgeMs)
    if (!landed) out = [...out, p]
  }
  return out
}

export function reconcileIncomingMessage(prev: ChatMessage[], incoming: ChatMessage, maxAgeMs = 60_000): ChatMessage[] {
  if (incoming.uuid && prev.some(m => m.uuid === incoming.uuid && m.role === incoming.role)) return prev

  if (incoming.role === 'user' && incoming.content.some(b => b.type === 'text')) {
    const incomingText = canonicalUserText(incoming)
    const incomingMs = Date.parse(incoming.timestamp || '') || Date.now()
    let matchIdx = -1
    let bestAge = Infinity
    for (let i = 0; i < prev.length; i++) {
      const m = prev[i]
      if (!m.uuid?.startsWith('opt-')) continue
      if (canonicalUserText(m) !== incomingText) continue
      const age = Math.abs((Date.parse(m.timestamp || '') || incomingMs) - incomingMs)
      if (age <= maxAgeMs && age < bestAge) { matchIdx = i; bestAge = age }
    }
    if (matchIdx >= 0) {
      const next = [...prev]
      next[matchIdx] = { ...incoming, delivery: 'delivered' }
      return next
    }
    return [...prev, { ...incoming, delivery: 'delivered' }]
  }

  return [...prev, incoming]
}

// Keep already loaded older pages only when they overlap the new page. Without
// an overlap we could silently join two ranges with missing messages in between.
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
