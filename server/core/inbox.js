import { randomUUID } from 'node:crypto'
import { createJsonState } from '../state.js'
import { httpError } from '../config.js'

const MAX_CARDS = 200

export function createInboxService({ file, llm, chatsState, sendToChat, createChat, onUpdate = () => {} }) {
  const state = createJsonState({
    file,
    defaultValue: () => ({ cards: [] }),
    validate: doc => doc && Array.isArray(doc.cards),
  })

  function list({ includeArchived = false } = {}) {
    const cards = state.read().cards
    return (includeArchived ? cards : cards.filter(c => !c.archived))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  function unreadCount() {
    return state.read().cards.filter(c => !c.archived && c.unread).length
  }

  function upsertCard(card) {
    let saved
    state.update(doc => {
      const cards = [...doc.cards]
      const idx = card.sessionId ? cards.findIndex(c => c.sessionId === card.sessionId && !c.archived) : -1
      const now = Date.now()
      if (idx >= 0) {
        saved = { ...cards[idx], ...card, id: cards[idx].id, updatedAt: now, unread: true }
        cards[idx] = saved
      } else {
        saved = { id: card.id || randomUUID(), createdAt: now, updatedAt: now, unread: true, archived: false, ...card }
        cards.unshift(saved)
      }
      return { cards: cards.slice(0, MAX_CARDS) }
    })
    onUpdate({ action: 'upsert', card: saved, unread: unreadCount() })
    return saved
  }

  async function recordTurnEnd(sessionId, finalText) {
    const text = String(finalText || '').trim()
    if (!text) return null
    const chat = chatsState.read()[sessionId]
    const title = chat?.title || sessionId.slice(0, 8)
    const edited = await llm.summarizeForInbox({ title, text, kind: 'chat' })
    const apStatus = chat?.autopilot?.status
    const needsYou = edited.needsYou || apStatus === 'blocked' || apStatus === 'done'
    return upsertCard({
      kind: needsYou ? 'needs_you' : 'update',
      sessionId,
      agent: chat?.agent || 'claude',
      chatTitle: title,
      headline: edited.headline,
      summary: edited.summary,
      question: edited.question,
      rawText: text.slice(0, 8000),
      gateway: edited.gateway,
    })
  }

  async function addDigest({ title, summary, rawText = '', sessionId = null, links = [], kind = 'digest' }) {
    const edited = rawText ? await llm.summarizeForInbox({ title, text: rawText, kind }) : null
    return upsertCard({
      kind,
      sessionId,
      chatTitle: title || 'Digest',
      headline: edited?.headline || title || 'Update',
      summary: edited?.summary || summary || '',
      question: edited?.question || null,
      rawText: rawText.slice(0, 8000),
      links,
      gateway: edited?.gateway || null,
    })
  }

  async function reply(cardId, text) {
    const clean = String(text || '').trim()
    if (!clean) throw httpError(400, 'reply text is required')
    const card = state.read().cards.find(c => c.id === cardId)
    if (!card) throw httpError(404, 'inbox card not found')

    let targetSessionId = card.sessionId
    if (targetSessionId) {
      await sendToChat(targetSessionId, clean)
    } else {
      const created = await createChat({
        title: card.headline || 'Inbox reply',
        prompt: `Context from Inbox card "${card.headline}":\n${card.summary}\n\nUser reply:\n${clean}`,
      })
      targetSessionId = created.id
    }

    let updated
    state.update(doc => ({
      cards: doc.cards.map(c => {
        if (c.id !== cardId) return c
        updated = {
          ...c,
          sessionId: targetSessionId,
          unread: false,
          lastReply: { text: clean, at: Date.now() },
          updatedAt: Date.now(),
        }
        return updated
      }),
    }))
    onUpdate({ action: 'reply', card: updated, unread: unreadCount() })
    return { ok: true, sessionId: targetSessionId, card: updated }
  }

  function mark(cardId, patch) {
    let updated = null
    state.update(doc => ({
      cards: doc.cards.map(c => {
        if (c.id !== cardId) return c
        updated = { ...c, ...patch }
        return updated
      }),
    }))
    if (!updated) throw httpError(404, 'inbox card not found')
    onUpdate({ action: 'mark', card: updated, unread: unreadCount() })
    return updated
  }

  return { list, unreadCount, recordTurnEnd, addDigest, reply, mark }
}
