import type { ChatMessage } from '../api'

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
  if (incoming.uuid && prev.some(m => m.uuid === incoming.uuid)) return prev

  if (incoming.role === 'user') {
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
