import { randomUUID } from 'node:crypto'
import { createJsonState } from '../state.js'
import { httpError } from '../config.js'

const VALID_ACTIONS = new Set([
  'archive',
  'snooze_tomorrow',
  'snooze_weekend',
  'snooze_someday',
  'list_read',
  'list_buy',
  'list_watch',
])

export const SOMEDAY_MS = 4_102_444_800_000 // 2100-01-01T00:00:00Z

function computeRuleSnooze(action, now) {
  if (action === 'snooze_someday') return SOMEDAY_MS
  const d = new Date(now)
  if (action === 'snooze_weekend') {
    const day = d.getDay()
    const add = day === 6 ? 7 : ((6 - day + 7) % 7 || 7)
    d.setDate(d.getDate() + add)
    d.setHours(9, 0, 0, 0)
    return d.getTime()
  }
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return d.getTime()
}

export function createAutoSwipeService({ file, brief, inbox, nowFn = () => Date.now() }) {
  const state = createJsonState({
    file,
    defaultValue: () => ({ rules: [] }),
    validate: doc => doc && Array.isArray(doc.rules),
  })

  function listRules() {
    return state.read().rules
  }

  function addRule({ match, action, applyExisting = true } = {}) {
    const cleanMatch = String(match || '').trim()
    if (!cleanMatch || cleanMatch.length > 140) throw httpError(400, 'match string is required (max 140 chars)')
    if (!VALID_ACTIONS.has(action)) throw httpError(400, `invalid action: ${action}`)

    const key = cleanMatch.toLowerCase()
    let saved
    state.update(doc => {
      const idx = doc.rules.findIndex(r => r.match.toLowerCase() === key)
      if (idx >= 0) {
        saved = { ...doc.rules[idx], match: cleanMatch, action, updatedAt: nowFn() }
        const rules = [...doc.rules]
        rules[idx] = saved
        return { rules }
      }
      saved = { id: randomUUID(), match: cleanMatch, action, createdAt: nowFn(), updatedAt: nowFn(), hits: 0 }
      return { rules: [saved, ...doc.rules].slice(0, 120) }
    })

    let appliedCount = 0
    if (applyExisting && inbox) {
      for (const card of inbox.list({ includeArchived: false })) {
        if (matchesRule(card, saved)) {
          applyRuleToExistingCard(card, saved)
          appliedCount++
        }
      }
    }
    return { rule: saved, appliedCount, rules: listRules() }
  }

  function deleteRule(id) {
    let removed = false
    state.update(doc => {
      const next = doc.rules.filter(r => r.id !== id)
      removed = next.length !== doc.rules.length
      return { rules: next }
    })
    if (!removed) throw httpError(404, 'auto-swipe rule not found')
    return { ok: true, rules: listRules() }
  }

  function matchesRule(card, rule) {
    const needle = String(rule?.match || '').trim().toLowerCase()
    if (!needle) return false
    const hay = `${card?.chatTitle || ''} ${card?.headline || ''} ${card?.meta?.from || ''} ${card?.meta?.subject || ''}`.toLowerCase()
    return hay.includes(needle)
  }

  function recordHit(ruleId) {
    state.update(doc => ({
      rules: doc.rules.map(r => r.id === ruleId ? { ...r, hits: (r.hits || 0) + 1, lastHitAt: nowFn() } : r),
    }))
  }

  function fileToBrief(card, bucket) {
    if (!brief?.add) return null
    return brief.add({
      bucket,
      title: card.headline || card.chatTitle || 'Inbox item',
      summary: card.summary || card.question || '',
      source: card.source || 'inbox',
      chatId: card.sessionId || null,
      note: card.chatTitle && card.chatTitle !== card.headline ? `From: ${card.chatTitle}` : '',
    })
  }

  function applyRuleToExistingCard(card, rule) {
    const now = nowFn()
    if (rule.action === 'archive') {
      inbox.mark(card.id, { archived: true, unread: false })
    } else if (rule.action.startsWith('snooze_')) {
      inbox.mark(card.id, { snoozedUntil: computeRuleSnooze(rule.action, now) })
    } else if (rule.action.startsWith('list_')) {
      const bucket = rule.action.slice(5)
      fileToBrief(card, bucket)
      inbox.mark(card.id, { archived: true, unread: false })
    }
    recordHit(rule.id)
  }

  /**
   * Transform applied to newly arriving Inbox cards before persistence.
   * Returns a patched card object (or the original card unchanged).
   */
  function applyOnIncoming(card) {
    const rules = listRules()
    for (const rule of rules) {
      if (!matchesRule(card, rule)) continue
      const now = nowFn()
      recordHit(rule.id)
      if (rule.action === 'archive') {
        return { ...card, archived: true, unread: false, autoSwipedBy: rule.id }
      }
      if (rule.action.startsWith('snooze_')) {
        return { ...card, snoozedUntil: computeRuleSnooze(rule.action, now), unread: false, archived: false, autoSwipedBy: rule.id }
      }
      if (rule.action.startsWith('list_')) {
        const bucket = rule.action.slice(5)
        fileToBrief(card, bucket)
        return { ...card, archived: true, unread: false, autoSwipedBy: rule.id }
      }
    }
    return card
  }

  function moveCardToList(cardId, bucket) {
    if (!['read', 'buy', 'watch'].includes(bucket)) throw httpError(400, 'bucket must be read, buy, or watch')
    const card = inbox.list({ includeArchived: true }).find(c => c.id === cardId)
    if (!card) throw httpError(404, 'inbox card not found')
    const briefItem = fileToBrief(card, bucket)
    const updated = inbox.mark(card.id, { archived: true, unread: false })
    return { ok: true, bucket, briefItem, card: updated }
  }

  return { listRules, addRule, deleteRule, applyOnIncoming, moveCardToList }
}
