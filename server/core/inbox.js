import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { createJsonState } from '../state.js'
import { httpError } from '../config.js'

const MAX_CARDS = 200
const DEFAULT_STALE_UPDATE_MS = 48 * 3600_000
const VALID_SOURCES = new Set(['email', 'chat', 'alert', 'digest'])

export function inferCardSource(card) {
  if (card?.source && VALID_SOURCES.has(card.source)) return card.source
  if (card?.sessionId) return 'chat'
  const head = String(card?.headline || card?.chatTitle || '')
  if (/^Schedule failed:/i.test(head)) return 'alert'
  const body = String(card?.summary || '')
  if (body.includes('Needs action:') || body.includes('Filtered silently:') || /\b(mail|email|zelle|invoice|bill|replies|reply needed|security alert|statement)\b/i.test(head)) {
    return 'email'
  }
  return 'digest'
}

function normalizeCard(card) {
  return {
    ...card,
    source: inferCardSource(card),
    ...(card.suggestion?.action === 'list' ? { suggestion: null } : {}),
    snoozedUntil: typeof card.snoozedUntil === 'number' && Number.isFinite(card.snoozedUntil) ? card.snoozedUntil : null,
  }
}

export function createInboxService({
  file,
  llm,
  chatsState,
  sendToChat,
  createChat,
  onUpdate = () => {},
  staleUpdateMs = DEFAULT_STALE_UPDATE_MS,
  nowFn = () => Date.now(),
}) {
  const state = createJsonState({
    file,
    defaultValue: () => ({ cards: [] }),
    validate: doc => doc && Array.isArray(doc.cards),
  })

  function isSnoozed(card, now) {
    return Boolean(card.snoozedUntil && card.snoozedUntil > now)
  }

  function computeCounts(cards, now) {
    let action = 0
    let updates = 0
    let email = 0
    let chat = 0
    let alert = 0
    let snoozed = 0
    let unread = 0
    for (const raw of cards) {
      if (raw.archived) continue
      const c = normalizeCard(raw)
      if (isSnoozed(c, now)) { snoozed++; continue }
      if (c.kind === 'needs_you') action++
      else updates++
      if (c.source === 'email') email++
      else if (c.source === 'chat') chat++
      else if (c.source === 'alert') alert++
      if (c.unread) unread++
    }
    return { action, updates, email, chat, alert, snoozed, unread }
  }

  function pruneStale(now = nowFn()) {
    let changed = false
    const doc = state.read()
    const needsMutation = doc.cards.some(c => {
      if (c.archived) return false
      if (c.snoozedUntil && c.snoozedUntil <= now) return true
      if (!isSnoozed(c, now) && c.kind !== 'needs_you' && staleUpdateMs > 0) {
        const ts = c.updatedAt || c.createdAt || 0
        if (ts > 0 && now - ts > staleUpdateMs) return true
      }
      return false
    })
    if (!needsMutation) return false

    state.update(cur => ({
      cards: cur.cards.map(c => {
        if (c.archived) return c
        if (c.snoozedUntil && c.snoozedUntil <= now) {
          changed = true
          return { ...c, snoozedUntil: null, unread: true, updatedAt: now }
        }
        if (!isSnoozed(c, now) && c.kind !== 'needs_you' && staleUpdateMs > 0) {
          const ts = c.updatedAt || c.createdAt || 0
          if (ts > 0 && now - ts > staleUpdateMs) {
            changed = true
            return { ...c, archived: true, unread: false, autoArchived: true }
          }
        }
        return c
      }),
    }))
    if (changed) emitUpdate('prune')
    return changed
  }

  function counts(now = nowFn()) {
    pruneStale(now)
    return computeCounts(state.read().cards, now)
  }

  function emitUpdate(action, extra = {}) {
    const c = computeCounts(state.read().cards, nowFn())
    onUpdate({ action, unread: c.unread, actionCount: c.action, counts: c, ...extra })
  }

  function list({ includeArchived = false } = {}) {
    const now = nowFn()
    pruneStale(now)
    const cards = state.read().cards.map(normalizeCard)
    return (includeArchived ? cards : cards.filter(c => !c.archived))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  const unreadCount = () => counts().unread
  const actionCount = () => counts().action

  function upsertCard(card) {
    let saved
    const now = nowFn()
    const normalizedInput = { ...card, source: inferCardSource(card) }
    state.update(doc => {
      const cards = [...doc.cards]
      let idx = -1
      if (normalizedInput.dedupeKey) {
        idx = cards.findIndex(c => c.dedupeKey === normalizedInput.dedupeKey && !c.archived)
      }
      if (idx < 0 && normalizedInput.sessionId) {
        idx = cards.findIndex(c => c.sessionId === normalizedInput.sessionId && !c.archived)
      }
      if (idx >= 0) {
        saved = normalizeCard({
          ...cards[idx],
          ...normalizedInput,
          id: cards[idx].id,
          updatedAt: now,
          unread: true,
          archived: false,
          snoozedUntil: null,
          suggestion: null,
        })
        cards[idx] = saved
      } else {
        saved = normalizeCard({
          id: normalizedInput.id || randomUUID(),
          createdAt: now,
          updatedAt: now,
          unread: true,
          archived: false,
          snoozedUntil: null,
          ...normalizedInput,
        })
        cards.unshift(saved)
      }
      return { cards: cards.slice(0, MAX_CARDS) }
    })
    emitUpdate('upsert', { card: saved })
    return saved
  }

  async function recordTurnEnd(sessionId, finalText, { isForeground = false } = {}) {
    const text = String(finalText || '').trim()
    if (!text) return null
    const chat = chatsState.read()[sessionId]
    const title = chat?.title || sessionId.slice(0, 8)
    const edited = await llm.summarizeForInbox({ title, text, kind: 'chat' })
    const apStatus = chat?.autopilot?.status
    const needsYou = Boolean(edited.needsYou || apStatus === 'blocked' || apStatus === 'done')
    if (isForeground && !needsYou) return null
    const attachments = extractTextAttachments(text)
    return upsertCard({
      kind: needsYou ? 'needs_you' : 'update',
      source: 'chat',
      sessionId,
      agent: chat?.agent || 'claude',
      chatTitle: title,
      headline: edited.headline,
      summary: edited.summary,
      question: edited.question,
      rawText: text.slice(0, 8000),
      ...(attachments.length ? { attachments } : {}),
      gateway: edited.gateway,
    })
  }

  function extractTextAttachments(text) {
    const out = []
    const seen = new Set()
    const mdImg = /!\[([^\]]*)\]\(([^)\s]+)\)/g
    let m
    while ((m = mdImg.exec(text)) && out.length < 6) {
      const target = m[2].replace(/^file:\/\//, '')
      if (seen.has(target)) continue
      seen.add(target)
      out.push({ type: 'image', title: m[1] || path.basename(target), target })
    }
    const mdLink = /\[([^\]]+)\]\(([^)\s]+\.(?:html|png|jpe?g|webp|gif|mp4|mov|webm|mp3|m4a|wav))\)/gi
    while ((m = mdLink.exec(text)) && out.length < 6) {
      const target = m[2].replace(/^file:\/\//, '')
      if (seen.has(target)) continue
      seen.add(target)
      const ext = target.split('.').pop().toLowerCase()
      const type = ext === 'html' ? 'html' : /^(mp4|mov|webm)$/.test(ext) ? 'video' : /^(mp3|m4a|wav)$/.test(ext) ? 'audio' : 'image'
      out.push({ type, title: m[1], target })
    }
    return out
  }

  async function addDigest({
    title,
    summary,
    rawText = '',
    sessionId = null,
    links = [],
    attachments = null,
    kind = 'digest',
    source = null,
    question = null,
    dedupeKey = null,
    chatTitle = null,
    meta = null,
  }) {
    const edited = rawText ? await llm.summarizeForInbox({ title, text: rawText, kind }) : null
    const resolvedHeadline = edited?.headline || title || 'Update'
    const resolvedTitle = chatTitle || title || 'Digest'
    const resolvedAttachments = Array.isArray(attachments) && attachments.length
      ? attachments.slice(0, 10)
      : (rawText ? extractTextAttachments(rawText) : [])
    return upsertCard({
      kind,
      source: source || inferCardSource({ sessionId, headline: resolvedHeadline, chatTitle: resolvedTitle, summary: edited?.summary || summary || '' }),
      sessionId,
      chatTitle: resolvedTitle,
      headline: resolvedHeadline,
      summary: edited?.summary || summary || '',
      question: question ?? edited?.question ?? null,
      rawText: rawText.slice(0, 8000),
      links,
      ...(resolvedAttachments.length ? { attachments: resolvedAttachments } : {}),
      dedupeKey: dedupeKey || null,
      meta: meta || undefined,
      gateway: edited?.gateway || null,
    })
  }

  async function reply(cardId, text, { keepOpen = false } = {}) {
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

    const now = nowFn()
    let updated
    state.update(doc => ({
      cards: doc.cards.map(c => {
        if (c.id !== cardId) return c
        updated = normalizeCard({
          ...c,
          sessionId: targetSessionId,
          unread: false,
          archived: keepOpen ? false : true,
          snoozedUntil: null,
          lastReply: { text: clean, at: now },
          updatedAt: now,
        })
        return updated
      }),
    }))
    emitUpdate('reply', { card: updated })
    return { ok: true, sessionId: targetSessionId, card: updated }
  }

  function applyPatch(card, patch) {
    const next = { ...card }
    if (typeof patch.unread === 'boolean') next.unread = patch.unread
    if (typeof patch.lastHuhAt === 'number' && Number.isFinite(patch.lastHuhAt)) next.lastHuhAt = patch.lastHuhAt
    if (typeof patch.archived === 'boolean') {
      next.archived = patch.archived
      if (patch.archived) {
        next.unread = false
        next.snoozedUntil = null
      }
    }
    if (patch.snoozedUntil === null) {
      next.snoozedUntil = null
    } else if (typeof patch.snoozedUntil === 'number' && Number.isFinite(patch.snoozedUntil)) {
      next.snoozedUntil = patch.snoozedUntil
      next.archived = false
      next.unread = false
    }
    if ('suggestion' in patch) {
      next.suggestion = patch.suggestion || null
    }
    return normalizeCard(next)
  }

  function mark(cardId, patch = {}) {
    let updated = null
    state.update(doc => ({
      cards: doc.cards.map(c => {
        if (c.id !== cardId) return c
        updated = applyPatch(c, patch)
        return updated
      }),
    }))
    if (!updated) throw httpError(404, 'inbox card not found')
    emitUpdate('mark', { card: updated })
    return updated
  }

  function clearForSession(sessionId, { opened = false } = {}) {
    if (!sessionId) return { ok: true, cleared: 0, ids: [] }
    const ids = []
    let read = false
    state.update(doc => ({
      cards: doc.cards.map(c => {
        if (c.archived || c.sessionId !== sessionId) return c
        // Seeing a question stops its alert. Only an answer or Archive resolves it.
        if (opened && c.kind === 'needs_you') {
          if (!c.unread) return c
          read = true
          return { ...c, unread: false }
        }
        ids.push(c.id)
        return normalizeCard({ ...c, archived: true, unread: false, snoozedUntil: null })
      }),
    }))
    if (read || ids.length) emitUpdate('clear_session', { sessionId, ids })
    return { ok: true, cleared: ids.length, ids }
  }

  function bulkMark({ ids = null, scope = null, olderThanHours = 72, source = null, patch = { archived: true } } = {}) {
    const now = nowFn()
    const idSet = Array.isArray(ids) ? new Set(ids.map(String)) : null
    const cutoff = now - Math.max(1, Number(olderThanHours) || 72) * 3600_000
    const affected = []

    const matches = (raw) => {
      const c = normalizeCard(raw)
      if (idSet) return idSet.has(c.id)
      if (c.archived || isSnoozed(c, now)) return false
      if (scope === 'updates') return c.kind !== 'needs_you'
      if (scope === 'older_than') return (c.updatedAt || c.createdAt || 0) < cutoff
      if (scope === 'source' && source) return c.source === source
      if (scope === 'all_active') return true
      return false
    }

    state.update(doc => ({
      cards: doc.cards.map(c => {
        if (!matches(c)) return c
        affected.push(c.id)
        return applyPatch(c, patch)
      }),
    }))
    if (affected.length) emitUpdate('bulk', { ids: affected, scope })
    const c = computeCounts(state.read().cards, now)
    return { ok: true, count: affected.length, ids: affected, unread: c.unread, actionCount: c.action, counts: c }
  }

  return {
    list,
    counts,
    unreadCount,
    actionCount,
    pruneStale,
    upsertCard,
    recordTurnEnd,
    addDigest,
    reply,
    mark,
    clearForSession,
    bulkMark,
  }
}
