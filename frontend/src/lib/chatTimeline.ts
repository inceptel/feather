import type { ChatMessage } from '../api'

export type TimelineItem =
  | { kind: 'activity'; key: string; messages: ChatMessage[] }
  | { kind: 'message'; key: string; msg: ChatMessage }

// Solid's <For> uses object identity. A stream append usually keeps message
// references, but a reconnect can supply entirely new objects for the same text.
function sameMessage(a: ChatMessage, b: ChatMessage) {
  return a === b || (a.role === b.role && a.timestamp === b.timestamp && a.delivery === b.delivery &&
    a.turnEnd === b.turnEnd && a.afterUuid === b.afterUuid &&
    (a.content === b.content || JSON.stringify(a.content) === JSON.stringify(b.content)))
}

export function chatTimeline(messages: ChatMessage[], previous: TimelineItem[]): TimelineItem[] {
  const bubbles = new Map<string, Extract<TimelineItem, { kind: 'message' }>>()
  const traces = new Map<string, ChatMessage>()
  for (const row of previous) {
    if (row.kind === 'message') bubbles.set(row.key, row)
    else for (const msg of row.messages) traces.set(msg.uuid, msg)
  }
  const items: TimelineItem[] = []
  for (const msg of messages) {
    const blocks = msg.content || []
    const text = blocks.some(b => b.type === 'text' && b.text?.trim())
    if (!text && !blocks.some(b => b.type === 'tool_use' || (b.type === 'thinking' && b.thinking?.trim()))) continue
    if (!text && msg.role === 'assistant') {
      const old = traces.get(msg.uuid)
      const step = old && sameMessage(old, msg) ? old : msg
      const last = items.at(-1)
      if (last?.kind === 'activity') last.messages.push(step)
      else items.push({ kind: 'activity', key: 'act:' + msg.uuid, messages: [step] })
    } else {
      const old = bubbles.get(msg.uuid)
      items.push(old && sameMessage(old.msg, msg) ? old : { kind: 'message', key: msg.uuid, msg })
    }
  }
  return items
}
