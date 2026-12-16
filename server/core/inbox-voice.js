import { httpError } from '../config.js'
import { SOMEDAY_MS } from './inbox-autoswipe.js'

function computePresetUntil(preset, now = Date.now()) {
  if (preset === 'someday') return SOMEDAY_MS
  if (preset === '4h') return now + 4 * 3600_000
  const d = new Date(now)
  if (preset === 'evening') {
    if (d.getHours() >= 18) d.setDate(d.getDate() + 1)
    d.setHours(18, 0, 0, 0)
    return d.getTime()
  }
  if (preset === 'weekend') {
    const day = d.getDay()
    const add = day === 6 ? 7 : ((6 - day + 7) % 7 || 7)
    d.setDate(d.getDate() + add)
    d.setHours(9, 0, 0, 0)
    return d.getTime()
  }
  if (preset === 'week') {
    const day = d.getDay()
    const add = day === 1 ? 7 : ((8 - day) % 7 || 7)
    d.setDate(d.getDate() + add)
    d.setHours(8, 0, 0, 0)
    return d.getTime()
  }
  if (preset === 'month') {
    d.setDate(d.getDate() + 30)
    d.setHours(9, 0, 0, 0)
    return d.getTime()
  }
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return d.getTime()
}

export function fallbackAutoTabs(cards) {
  const defs = [
    { id: 'home', emoji: '🏠', label: 'Home & HOA', re: /\b(hoa|broadwater|pool|jandy|gutter|rachio|nest|house|pepper|crescent|laurie)\b/i },
    { id: 'money', emoji: '💰', label: 'Money & Docs', re: /\b(chase|monarch|quanta|hanguk|docusign|bank|invoice|renewal|jewelers|ibkr|cboe|tax|fidelity|zelle|credit|balance|dues)\b/i },
    { id: 'travel', emoji: '✈️', label: 'Travel', re: /\b(delta|united|flight|denver|atl|refund|hotel|trip)\b/i },
    { id: 'tech', emoji: '🤖', label: 'Feather & AI', re: /\b(feather|pr #|wiki|claude|codex|omp|phone bridge|jellyfin|opensubtitles|liquid glass|imessage|duet)\b/i },
    { id: 'alerts', emoji: '🔔', label: 'Alerts & Noise', isNoise: true, re: /\b(twilio|verify|password|reset|lastpass|experian|icloud|meta|security|sign-in|blocked|unsubscribe|rsvp)\b/i },
  ]
  const buckets = new Map(defs.map(d => [d.id, { id: d.id, emoji: d.emoji, label: d.label, isNoise: Boolean(d.isNoise), cardIds: [] }]))
  const other = { id: 'other', emoji: '💬', label: 'Other', isNoise: false, cardIds: [] }

  for (const c of cards) {
    const hay = `${c.chatTitle || ''} ${c.headline || ''} ${c.summary || ''}`
    const hit = defs.find(d => d.re.test(hay))
    if (hit) buckets.get(hit.id).cardIds.push(c.id)
    else other.cardIds.push(c.id)
  }

  const out = [...buckets.values()].filter(b => b.cardIds.length > 0)
  if (other.cardIds.length) out.push(other)
  return out
}

function normalizeLlmTabs(rawTabs, cards) {
  if (!Array.isArray(rawTabs) || !rawTabs.length) return null
  const validIds = new Set(cards.map(c => c.id))
  const assigned = new Set()
  const out = []

  for (const t of rawTabs.slice(0, 7)) {
    const label = String(t?.label || '').trim().slice(0, 28)
    if (!label) continue
    const emoji = String(t?.emoji || '📁').trim().slice(0, 4)
    const ids = []
    for (const rawId of Array.isArray(t?.cardIds) ? t.cardIds : []) {
      const id = String(rawId)
      if (validIds.has(id) && !assigned.has(id)) {
        assigned.add(id)
        ids.push(id)
      }
    }
    if (ids.length) {
      out.push({
        id: label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `tab-${out.length}`,
        emoji,
        label,
        isNoise: Boolean(t?.isNoise),
        cardIds: ids,
      })
    }
  }
  const leftovers = cards.filter(c => !assigned.has(c.id)).map(c => c.id)
  if (leftovers.length) {
    const existingOther = out.find(t => t.id === 'other' || t.isNoise)
    if (existingOther) existingOther.cardIds.push(...leftovers)
    else out.push({ id: 'other', emoji: '💬', label: 'Other', isNoise: false, cardIds: leftovers })
  }
  return out.length ? out : null
}

function fallbackVoicePlan(text, cards, selectedCardId) {
  const clean = String(text || '').trim()
  const low = clean.toLowerCase()
  const findByKeyword = (kw) => {
    const tokens = kw.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 2)
    return cards.filter(c => {
      const hay = `${c.chatTitle || ''} ${c.headline || ''} ${c.summary || ''}`.toLowerCase()
      return tokens.some(t => hay.includes(t))
    }).map(c => c.id)
  }

  if (/^(archive|clear|dismiss)\b/i.test(low)) {
    const rest = clean.replace(/^(archive|clear|dismiss)\s+(all\s+)?(the\s+)?/i, '')
    const ids = rest && !/^(this|it|current)$/i.test(rest) ? findByKeyword(rest) : (selectedCardId ? [selectedCardId] : [])
    if (ids.length) return { spokenReply: `Archived ${ids.length} item${ids.length === 1 ? '' : 's'}.`, actions: [{ tool: 'archive_cards', cardIds: ids }] }
  }
  if (/^snooze\b/i.test(low)) {
    const preset = /someday/i.test(low) ? 'someday' : /weekend/i.test(low) ? 'weekend' : /week/i.test(low) ? 'week' : /evening/i.test(low) ? 'evening' : 'tomorrow'
    const ids = selectedCardId ? [selectedCardId] : []
    if (ids.length) return { spokenReply: `Snoozed until ${preset}.`, actions: [{ tool: 'snooze_cards', cardIds: ids, preset }] }
  }
  if (/^(huh|ping)\b/i.test(low)) {
    const ids = selectedCardId ? [selectedCardId] : cards.filter(c => c.source === 'chat').slice(0, 10).map(c => c.id)
    if (ids.length) return { spokenReply: `Sent huh check-in to ${ids.length} chat${ids.length === 1 ? '' : 's'}.`, actions: [{ tool: 'huh_cards', cardIds: ids }] }
  }
  return { spokenReply: 'Routed your message.', actions: [{ tool: 'route_message', text: clean }] }
}

export function createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm, nowFn = () => Date.now() }) {
  let tabsCache = { fingerprint: '', tabs: [], source: 'fallback', at: 0 }

  async function getAutoTabs({ force = false } = {}) {
    const active = inbox.list({ includeArchived: false }).filter(c => !(c.snoozedUntil && c.snoozedUntil > nowFn()))
    const fingerprint = active.map(c => `${c.id}:${c.headline}`).join('|')
    if (!force && tabsCache.fingerprint === fingerprint && tabsCache.tabs.length) {
      return { tabs: tabsCache.tabs, source: tabsCache.source, count: active.length }
    }
    if (!active.length) {
      tabsCache = { fingerprint, tabs: [], source: 'empty', at: nowFn() }
      return { tabs: [], source: 'empty', count: 0 }
    }

    let tabs = null
    let source = 'fallback'
    if (llm?.complete) {
      const compact = active.slice(0, 60).map((c, i) => `${i + 1}. id=${c.id} | ${c.chatTitle} — ${c.headline}`).join('\n')
      try {
        const res = await llm.complete({
          system: `Organize a busy user's inbox items into 3 to 6 crisp, real-life topic tabs so they never feel overwhelmed by raw notifications.
Put low-priority automated alerts, verification pings, password resets, and marketing noise into a single tab with "isNoise": true (e.g. "Alerts & Noise").
Return ONLY valid JSON: {"tabs":[{"label":"2-3 words max","emoji":"single emoji","isNoise":false,"cardIds":["exact id",...]}]}
Every single card id MUST appear in exactly one tab.`,
          user: compact,
          maxTokens: 900,
          temperature: 0.1,
          json: true,
          timeoutMs: 9000,
        })
        const cleaned = res.text.replace(/^```(?:json)?\s*|\s*```$/g, '')
        const parsed = JSON.parse(cleaned)
        tabs = normalizeLlmTabs(parsed?.tabs, active)
        if (tabs) source = res.gateway || 'llm'
      } catch { /* fall back to deterministic classifier */ }
    }
    if (!tabs) tabs = fallbackAutoTabs(active)
    tabsCache = { fingerprint, tabs, source, at: nowFn() }
    return { tabs, source, count: active.length }
  }

  async function executeVoiceCommand({ text, selectedCardId = null, activeTab = null, visibleCardIds = [], screenImage = null } = {}) {
    const clean = String(text || '').trim()
    if (!clean) throw httpError(400, 'voice command text is required')

    const active = inbox.list({ includeArchived: false }).filter(c => !(c.snoozedUntil && c.snoozedUntil > nowFn()))
    const byId = new Map(active.map(c => [c.id, c]))
    const onScreenSet = new Set(Array.isArray(visibleCardIds) ? visibleCardIds.map(String) : [])
    const validImage = typeof screenImage === 'string' && /^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(screenImage) && screenImage.length <= 420_000
      ? screenImage
      : null
    let plan = null
    let usedVision = false

    if (llm?.complete) {
      const listStr = active.slice(0, 50).map((c, i) => {
        const flags = [
          c.id === selectedCardId ? 'CURRENTLY OPEN' : '',
          onScreenSet.has(c.id) ? 'ON SCREEN' : '',
        ].filter(Boolean).join(', ')
        return `${i + 1}. id="${c.id}"${flags ? ` [${flags}]` : ''} | ${c.chatTitle} :: ${c.headline} | ${(c.summary || '').slice(0, 90)}`
      }).join('\n')
      const system = `You are the Screen-Aware Hot-Mic Voice Commander for Feather Inbox. You can see the user's current screen, which tab they are viewing, which cards are [ON SCREEN], and which card is [CURRENTLY OPEN].
Call ALL appropriate tools immediately to satisfy natural multi-part requests (e.g. "anything from Meta archive it", "archive these on screen", "snooze the second one to tomorrow", "tell Zak yes", "start a new chat about X").
Return ONLY valid JSON:
{
  "spokenReply": "1 crisp spoken sentence confirming what you did (max 140 chars)",
  "actions": [ ...one or more tool objects... ]
}
Allowed tools in "actions":
- {"tool":"archive_cards","cardIds":["id",...]} — archive/clear/dismiss matching cards
- {"tool":"snooze_cards","cardIds":["id",...],"preset":"4h|evening|tomorrow|weekend|week|month|someday"}
- {"tool":"move_to_list","cardIds":["id",...],"bucket":"read|buy|watch"} — save to Brief list & archive
- {"tool":"reply_card","cardId":"id","text":"concise message to send"} — reply to a specific inbox thread/chat
- {"tool":"huh_cards","cardIds":["id",...]} — send low-effort HUH check-in to specific chats (or omit cardIds to HUH all open chats)
- {"tool":"add_autoswipe","match":"sender/title keyword","action":"archive|snooze_tomorrow|snooze_weekend|snooze_someday|list_read|list_buy|list_watch"}
- {"tool":"open_card","cardId":"id"} — focus/open a thread on screen
- {"tool":"route_message","text":"user request"} — when the user asks a new question, starts a new task, or talks about something not in the inbox list`
      const textPrompt = `Active tab: ${activeTab || 'All'}\nSpoken request: "${clean}"\n\nActive inbox items:\n${listStr || '(empty)'}`
      const userPayload = validImage
        ? [{ type: 'text', text: textPrompt }, { type: 'image_url', image_url: { url: validImage } }]
        : textPrompt

      try {
        const res = await llm.complete({ system, user: userPayload, maxTokens: 450, temperature: 0.1, json: true, timeoutMs: 12_000 })
        const cleaned = res.text.replace(/^```(?:json)?\s*|\s*```$/g, '')
        const parsed = JSON.parse(cleaned)
        if (parsed && Array.isArray(parsed.actions)) {
          plan = parsed
          usedVision = Boolean(validImage)
        }
      } catch {
        // Retry text-only if upstream gateway rejected multimodal image_url
        if (validImage) {
          try {
            const res = await llm.complete({ system, user: textPrompt, maxTokens: 450, temperature: 0.1, json: true, timeoutMs: 10_000 })
            const cleaned = res.text.replace(/^```(?:json)?\s*|\s*```$/g, '')
            const parsed = JSON.parse(cleaned)
            if (parsed && Array.isArray(parsed.actions)) plan = parsed
          } catch { /* fall back below */ }
        }
      }
    }

    if (!plan) plan = fallbackVoicePlan(clean, active, selectedCardId)

    const executed = []
    const undoIds = []
    let openCardId = null

    for (const act of (plan.actions || []).slice(0, 10)) {
      const tool = act?.tool
      if (tool === 'archive_cards') {
        const ids = (Array.isArray(act.cardIds) ? act.cardIds : []).filter(id => byId.has(id))
        if (ids.length) {
          inbox.bulkMark({ ids, patch: { archived: true } })
          undoIds.push(...ids)
          executed.push({ tool, count: ids.length, label: `Archived ${ids.length}` })
        }
      } else if (tool === 'snooze_cards') {
        const ids = (Array.isArray(act.cardIds) ? act.cardIds : []).filter(id => byId.has(id))
        if (ids.length) {
          const until = computePresetUntil(act.preset || 'tomorrow', nowFn())
          inbox.bulkMark({ ids, patch: { snoozedUntil: until } })
          undoIds.push(...ids)
          executed.push({ tool, count: ids.length, label: `Snoozed ${ids.length} → ${act.preset || 'tomorrow'}` })
        }
      } else if (tool === 'move_to_list') {
        const ids = (Array.isArray(act.cardIds) ? act.cardIds : []).filter(id => byId.has(id))
        const bucket = ['read', 'buy', 'watch'].includes(act.bucket) ? act.bucket : 'read'
        for (const id of ids) {
          autoSwipe.moveCardToList(id, bucket)
          undoIds.push(id)
        }
        if (ids.length) executed.push({ tool, count: ids.length, label: `Moved ${ids.length} → ${bucket.toUpperCase()}` })
      } else if (tool === 'reply_card' && act.cardId && byId.has(act.cardId) && act.text) {
        const rep = await inbox.reply(act.cardId, String(act.text), { keepOpen: true })
        openCardId = act.cardId
        executed.push({ tool, sessionId: rep.sessionId, label: `Replied to ${byId.get(act.cardId).chatTitle}` })
      } else if (tool === 'huh_cards') {
        const ids = Array.isArray(act.cardIds) && act.cardIds.length ? act.cardIds.filter(id => byId.has(id)) : null
        const res = await inboxActions.huhAll(ids ? { ids } : { limit: 20 })
        executed.push({ tool, count: res.count, label: `Sent HUH to ${res.count} chat${res.count === 1 ? '' : 's'}` })
      } else if (tool === 'add_autoswipe' && act.match && act.action) {
        const res = autoSwipe.addRule({ match: String(act.match), action: act.action, applyExisting: true })
        executed.push({ tool, count: res.appliedCount, label: `Auto-Swipe "${act.match}" (${res.appliedCount} swept)` })
      } else if (tool === 'open_card' && act.cardId && byId.has(act.cardId)) {
        openCardId = act.cardId
        executed.push({ tool, cardId: act.cardId, label: `Opened ${byId.get(act.cardId).chatTitle}` })
      } else if (tool === 'route_message' && act.text) {
        const routed = await inboxActions.routeMessage({ text: String(act.text) })
        executed.push({ tool, sessionId: routed.targetSessionId, label: `${routed.mode === 'new' ? 'Started OMP chat' : 'Routed to'} ${routed.targetTitle}` })
      }
    }

    return {
      ok: true,
      transcript: clean,
      spokenReply: String(plan.spokenReply || executed.map(e => e.label).join(' · ') || 'Done.').slice(0, 220),
      executed,
      undoIds: [...new Set(undoIds)],
      openCardId,
      usedVision,
    }
  }

  return { getAutoTabs, executeVoiceCommand }
}
