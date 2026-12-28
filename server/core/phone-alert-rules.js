import { createHash } from 'node:crypto'
import { isBootstrapPrompt, isInternalSidecarText, textParts } from '../harnesses/common.js'

export const HOUR = 3600_000
export const SETTLE = 60_000
const MIN_TURN = 120_000

export function pendingChat(card, now) {
  return card.source === 'chat' && card.sessionId && card.unread && !card.archived
    && !(card.snoozedUntil > now) && card.updatedAt > now - 6 * HOUR
}

function words(msg) {
  return textParts(msg.content).join('\n').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
}

function preview(value, limit) {
  const clean = String(value || '').replace(/```[\s\S]*?```/g, '')
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`#>|]/g, '').replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  return chars.length <= limit ? clean : chars.slice(0, limit - 1).join('').replace(/\s+\S*$/, '') + '…'
}

// Use the last real input, never a tool result, progress update, or another
// agent's message. An injected prompt ends eligibility for the previous one.
export function chatAlert(card, session, page, now) {
  if (!pendingChat(card, now) || !session || session.archived || session.standby || session.isSidecarPeer
      || session.automated || session.autopilot || session.lastInputAutomated || page.working) return null
  const messages = page.messages
  const last = messages.at(-1)
  if (last?.role !== 'assistant' || last.phase === 'commentary' || last.aborted
      || (Array.isArray(last.content) && last.content.some(b => b.type === 'tool_use' || b.type === 'tool_result'))) return null
  const answer = words(last)
  const at = Date.parse(last.timestamp)
  if (!answer || !Number.isFinite(at) || now - at < SETTLE) return null
  const user = messages.findLast(m => m.role === 'user' && words(m))
  if (!user) return null
  const prompt = words(user)
  const start = Date.parse(user.timestamp)
  if (!Number.isFinite(start) || start >= at || isBootstrapPrompt(prompt) || isInternalSidecarText(prompt)
      || /^(?:\[(?:feather|sidecar|automatic)\b|# AGENTS\.md\b|<feather-)/i.test(prompt)) return null

  // Without a summary gateway Inbox flags a question but leaves question null.
  const question = card.question || (card.gateway === 'fallback' && card.kind === 'needs_you' && /\?$/.test(answer)
    ? answer.split('\n').at(-1) : '')
  if (!question && at - start < MIN_TURN) return null
  return {
    key: createHash('sha256').update(JSON.stringify([card.sessionId, start, answer.slice(0, 60)])).digest('hex'),
    at, sessionId: card.sessionId,
    title: preview(session.title || card.chatTitle, 70) || 'Feather chat',
    body: question ? 'Needs you: ' + preview(question, 200) : preview(answer, 200) || 'Your reply is ready.',
  }
}

// Apple can display the declarative notification directly. Other browsers
// pass this same envelope to the installed Feather service worker.
export function pushPayload(base, { title, body, sessionId }) {
  const url = new URL(base)
  if (sessionId) url.hash = encodeURIComponent(sessionId)
  return { web_push: 8030, notification: { title, body, navigate: url.href, tag: url.href, lang: 'en' } }
}
