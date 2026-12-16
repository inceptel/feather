import { httpError } from '../config.js'
import { SOMEDAY_MS } from './inbox-autoswipe.js'

function computePresetUntil(preset, now = Date.now()) {
  if (preset === 'someday') return SOMEDAY_MS
  if (preset === '4h') return now + 4 * 3600_000
  const d = new Date(now)
  if (preset === 'evening') { if (d.getHours() >= 18) d.setDate(d.getDate() + 1); d.setHours(18, 0, 0, 0); return d.getTime() }
  if (preset === 'weekend') { const day = d.getDay(); d.setDate(d.getDate() + (day === 6 ? 7 : ((6 - day + 7) % 7 || 7))); d.setHours(9, 0, 0, 0); return d.getTime() }
  if (preset === 'week') { const day = d.getDay(); d.setDate(d.getDate() + (day === 1 ? 7 : ((8 - day) % 7 || 7))); d.setHours(8, 0, 0, 0); return d.getTime() }
  if (preset === 'month') { d.setDate(d.getDate() + 30); d.setHours(9, 0, 0, 0); return d.getTime() }
  d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0)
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

const CHUNK_TTL_MS = 60_000
const MAX_CHUNKS = 12

export function isCancelPhrase(text) {
  return /^(never\s*mind|scratch that|cancel that|forget it|ignore that|disregard|stop)$/i.test(String(text || '').trim().replace(/[.!?,]+$/, ''))
}

export function looksIncompleteFragment(text) {
  const clean = String(text || '').trim()
  if (!clean) return true
  if (clean.endsWith('...') || clean.endsWith('…') || clean.endsWith(',')) return true
  if (/\b(and|or|but|so|actually|wait|hold on|um+|uh+|like|also|then|because|if|when|about|from|to|for|with|that|this|the|a|an)$/i.test(clean)) return true
  const words = clean.split(/\s+/).filter(Boolean)
  // Short noun-only opener like "anything from Meta" or "that HOA email" with no verb yet
  const hasActionVerb = /\b(archive|clear|dismiss|delete|drop|snooze|delay|remind|move|save|put|reply|tell|ask|say|send|huh|ping|open|show|read|start|create|make|auto.?swipe|always|sweep|what|who|why|how|check|summarize|list|yes|no|ok|okay|done|flush)\b/i.test(clean)
  if (words.length <= 5 && !hasActionVerb) return true
  return false
}

function fallbackVoicePlan(text, cards, selectedCardId, { allowHold = false } = {}) {
  const clean = String(text || '').trim()
  if (isCancelPhrase(clean)) return { decision: 'discard', spokenReply: '', actions: [] }
  if (allowHold && looksIncompleteFragment(clean)) {
    return { decision: 'hold', holdReason: 'Waiting for rest of thought', spokenReply: '', actions: [] }
  }
  const low = clean.toLowerCase()
  const findByKeyword = (kw) => {
    const tokens = kw.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 2)
    return cards.filter(c => {
      const hay = `${c.chatTitle || ''} ${c.headline || ''} ${c.summary || ''}`.toLowerCase()
      return tokens.some(t => hay.includes(t))
    }).map(c => c.id)
  }

  if (/\b(archive|clear|dismiss)\b/i.test(low)) {
    const rest = clean.replace(/^.*?\b(archive|clear|dismiss)\b\s*(all\s+)?(the\s+)?/i, '')
    const pre = clean.replace(/\b(archive|clear|dismiss)\b.*$/i, '').replace(/^(so|okay|alright|anything|everything|all|from|about|the)\s+/ig, '').trim()
    const kw = (rest && !/^(this|it|them|those|these|current|all|everything)$/i.test(rest)) ? rest : pre
    const ids = kw ? findByKeyword(kw) : (selectedCardId ? [selectedCardId] : [])
    if (ids.length) return { decision: 'execute', spokenReply: `Archived ${ids.length} item${ids.length === 1 ? '' : 's'}.`, actions: [{ tool: 'archive_cards', cardIds: ids }] }
  }
  if (/\bsnooze\b/i.test(low)) {
    const preset = /someday/i.test(low) ? 'someday' : /weekend/i.test(low) ? 'weekend' : /week/i.test(low) ? 'week' : /evening/i.test(low) ? 'evening' : 'tomorrow'
    const ids = selectedCardId ? [selectedCardId] : []
    if (ids.length) return { decision: 'execute', spokenReply: `Snoozed until ${preset}.`, actions: [{ tool: 'snooze_cards', cardIds: ids, preset }] }
  }
  if (/^(huh|ping)\b/i.test(low)) {
    const ids = selectedCardId ? [selectedCardId] : cards.filter(c => c.source === 'chat').slice(0, 10).map(c => c.id)
    if (ids.length) return { decision: 'execute', spokenReply: `Sent huh check-in to ${ids.length} chat${ids.length === 1 ? '' : 's'}.`, actions: [{ tool: 'huh_cards', cardIds: ids }] }
  }
  return { decision: 'execute', spokenReply: 'Routed your message.', actions: [{ tool: 'route_message', text: clean }] }
}

export function createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm, providers = null, nowFn = () => Date.now() }) {
  let tabsCache = { fingerprint: '', tabs: [], source: 'fallback', at: 0 }
  const chunkBuffers = new Map() // sessionId -> { chunks: [{ text, at }], updatedAt }

  function getBuffer(sessionId) {
    const key = String(sessionId || 'default')
    const cur = chunkBuffers.get(key)
    if (cur && nowFn() - cur.updatedAt > CHUNK_TTL_MS) {
      chunkBuffers.delete(key)
      return { key, chunks: [] }
    }
    return { key, chunks: cur ? [...cur.chunks] : [] }
  }

  function clearChunkBuffer(sessionId = 'default') {
    const key = String(sessionId || 'default')
    const had = chunkBuffers.get(key)?.chunks?.length || 0
    chunkBuffers.delete(key)
    return { ok: true, cleared: had }
  }

  async function getAutoTabs({ force = false } = {}) {
    const active = inbox.list({ includeArchived: false }).filter(c => !(c.snoozedUntil && c.snoozedUntil > nowFn()))
    const activeIds = new Set(active.map(c => c.id))
    const fingerprint = active.map(c => `${c.id}:${c.headline}`).join('|')
    if (!active.length) {
      tabsCache = { fingerprint, tabs: [], source: 'empty', at: nowFn() }
      return { tabs: [], source: 'empty', count: 0 }
    }
    if (!force && tabsCache.fingerprint === fingerprint && tabsCache.tabs.length) {
      return { tabs: tabsCache.tabs, source: tabsCache.source, count: active.length }
    }
    // Fast-path: if all current active cards are already classified in cache (user only archived/snoozed),
    // prune removed IDs in 0ms without reshuffling tab IDs or waiting on an LLM call!
    if (!force && tabsCache.tabs.length) {
      const cachedIds = new Set(tabsCache.tabs.flatMap(t => t.cardIds))
      const allCovered = active.every(c => cachedIds.has(c.id))
      if (allCovered) {
        const pruned = tabsCache.tabs
          .map(t => ({ ...t, cardIds: t.cardIds.filter(id => activeIds.has(id)) }))
          .filter(t => t.cardIds.length > 0)
        tabsCache = { fingerprint, tabs: pruned, source: tabsCache.source, at: nowFn() }
        return { tabs: pruned, source: tabsCache.source, count: active.length }
      }
    }

    let tabs = null
    let source = 'fallback'
    const compact = active.slice(0, 60).map((c, i) => `${i + 1}. id=${c.id} | ${c.chatTitle} — ${c.headline}`).join('\n')
    const tabSystem = `Organize a busy user's inbox items into 3 to 6 crisp, real-life topic tabs so they never feel overwhelmed by raw notifications.
Put low-priority automated alerts, verification pings, password resets, and marketing noise into a single tab with "isNoise": true (e.g. "Alerts & Noise").
Return ONLY valid JSON: {"tabs":[{"label":"2-3 words max","emoji":"single emoji","isNoise":false,"cardIds":["exact id",...]}]}
Every single card id MUST appear in exactly one tab.`

    const tryParseTabs = (rawText, gw) => {
      const cleaned = String(rawText || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
      const parsed = JSON.parse(cleaned)
      const norm = normalizeLlmTabs(parsed?.tabs, active)
      if (norm) { tabs = norm; source = gw }
    }

    if (providers?.completeCodexBrain) {
      try {
        const res = await providers.completeCodexBrain({ system: tabSystem, userText: compact, timeoutMs: 4500 })
        if (res?.text) tryParseTabs(res.text, res.gateway)
      } catch { /* fall through */ }
    }
    if (!tabs && llm?.complete) {
      try {
        const res = await llm.complete({ system: tabSystem, user: compact, maxTokens: 900, temperature: 0.1, json: true, timeoutMs: 3500 })
        tryParseTabs(res.text, res.gateway || 'llm')
      } catch { /* fall back to deterministic classifier */ }
    }
    if (!tabs) tabs = fallbackAutoTabs(active)
    tabsCache = { fingerprint, tabs, source, at: nowFn() }
    return { tabs, source, count: active.length }
  }

  async function planWithBrain({ system, textPrompt, validImage }) {
    const parse = (raw) => {
      const cleaned = String(raw || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
      const parsed = JSON.parse(cleaned)
      if (!parsed || typeof parsed !== 'object') return null
      if (!parsed.decision && Array.isArray(parsed.actions)) parsed.decision = 'execute'
      return parsed
    }
    if (providers?.completeCodexBrain) {
      try {
        const res = await providers.completeCodexBrain({ system, userText: textPrompt, imageDataUrl: validImage, timeoutMs: 14_000 })
        const parsed = res ? parse(res.text) : null
        if (parsed) return { plan: parsed, usedVision: Boolean(res.usedVision), brain: res.gateway }
      } catch { /* fall through to llm.complete */ }
    }
    if (llm?.complete) {
      const userPayload = validImage
        ? [{ type: 'text', text: textPrompt }, { type: 'image_url', image_url: { url: validImage } }]
        : textPrompt
      try {
        const res = await llm.complete({ system, user: userPayload, maxTokens: 480, temperature: 0.1, json: true, timeoutMs: 12_000 })
        const parsed = parse(res.text)
        if (parsed) return { plan: parsed, usedVision: Boolean(validImage), brain: res.gateway || 'llm' }
      } catch {
        if (validImage) {
          try {
            const res = await llm.complete({ system, user: textPrompt, maxTokens: 480, temperature: 0.1, json: true, timeoutMs: 10_000 })
            const parsed = parse(res.text)
            if (parsed) return { plan: parsed, usedVision: false, brain: res.gateway || 'llm' }
          } catch { /* fall back below */ }
        }
      }
    }
    return null
  }

  async function executeVoiceCommand({
    text = '',
    sessionId = 'default',
    allowHold = false,
    forceFlush = false,
    selectedCardId = null,
    activeTab = null,
    visibleCardIds = [],
    screenImage = null,
  } = {}) {
    const incoming = String(text || '').trim()
    const buf = getBuffer(sessionId)
    const nextChunks = incoming
      ? [...buf.chunks, { text: incoming, at: nowFn() }].slice(-MAX_CHUNKS)
      : buf.chunks
    if (!nextChunks.length) throw httpError(400, 'voice command text is required')

    const combined = nextChunks.map(c => c.text).join(' ').trim()
    const canHold = Boolean(allowHold && !forceFlush && nextChunks.length < MAX_CHUNKS)

    if (incoming && isCancelPhrase(incoming)) {
      chunkBuffers.delete(buf.key)
      return {
        ok: true, decision: 'discard', transcript: combined, spokenReply: '',
        heldChunks: [], executed: [], undoIds: [], openCardId: null, usedVision: false,
      }
    }

    const active = inbox.list({ includeArchived: false }).filter(c => !(c.snoozedUntil && c.snoozedUntil > nowFn()))
    const byId = new Map(active.map(c => [c.id, c]))
    const onScreenSet = new Set(Array.isArray(visibleCardIds) ? visibleCardIds.map(String) : [])
    const validImage = typeof screenImage === 'string' && /^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(screenImage) && screenImage.length <= 420_000
      ? screenImage
      : null

    const listStr = active.slice(0, 50).map((c, i) => {
      const flags = [
        c.id === selectedCardId ? 'CURRENTLY OPEN' : '',
        onScreenSet.has(c.id) ? 'ON SCREEN' : '',
      ].filter(Boolean).join(', ')
      return `${i + 1}. id="${c.id}"${flags ? ` [${flags}]` : ''} | ${c.chatTitle} :: ${c.headline} | ${(c.summary || '').slice(0, 90)}`
    }).join('\n')

    const chunkSection = nextChunks.length > 1
      ? `Accumulated speech chunks (paginated across pauses):\n${nextChunks.map((c, i) => `  [Chunk ${i + 1}]: "${c.text}"`).join('\n')}\nCombined: "${combined}"`
      : `Spoken request: "${combined}"`

    const holdInstruction = canHold
      ? `INTELLIGENT CHUNKING (paginate if chunked too soon):
- If the combined speech looks cut off mid-thought, trails off ("and...", "so...", "actually...", "anything from Meta..."), or names a target with no clear action yet, return {"decision":"hold","holdReason":"brief reason","spokenReply":"","actions":[]} so we keep grabbing the next chunks without firing early!
- If it is clearly background/kid chatter or "never mind / scratch that", return {"decision":"discard","spokenReply":"","actions":[]}.
- Once the combined chunks form a complete actionable request (even across multiple chunks), return "decision":"execute" with ALL appropriate tools.`
      : `Execute immediately ("decision":"execute") using the combined request.`

    const system = `You are the Screen-Aware Hands-Free Voice Commander for Feather Inbox. You see the user's current screen, active tab, [ON SCREEN] cards, and [CURRENTLY OPEN] card.
${holdInstruction}

Return ONLY valid JSON:
{
  "decision": "execute" | "hold" | "discard",
  "holdReason": "optional short reason when holding",
  "spokenReply": "1 crisp spoken sentence confirming what you did (max 140 chars; empty when holding/discarding)",
  "actions": [ ...one or more tool objects when executing... ]
}
Allowed tools in "actions":
- {"tool":"archive_cards","cardIds":["id",...]} — archive/clear/dismiss matching cards
- {"tool":"snooze_cards","cardIds":["id",...],"preset":"4h|evening|tomorrow|weekend|week|month|someday"}
- {"tool":"move_to_list","cardIds":["id",...],"bucket":"read|buy|watch"} — save to Brief list & archive
- {"tool":"reply_card","cardId":"id","text":"concise message to send"} — reply to a specific inbox thread/chat
- {"tool":"huh_cards","cardIds":["id",...]} — send low-effort HUH check-in to specific chats (or omit cardIds to HUH all open chats)
- {"tool":"add_autoswipe","match":"sender/title keyword","action":"archive|snooze_tomorrow|snooze_weekend|snooze_someday|list_read|list_buy|list_watch"}
- {"tool":"open_card","cardId":"id"} — focus/open a thread on screen
- {"tool":"route_message","text":"user request"} — new question/task not targeting an existing inbox card`

    const textPrompt = `Active tab: ${activeTab || 'All'}\n${chunkSection}\n\nActive inbox items:\n${listStr || '(empty)'}`
    const brainRes = await planWithBrain({ system, textPrompt, validImage })
    const plan = brainRes?.plan || fallbackVoicePlan(combined, active, selectedCardId, { allowHold: canHold })
    const usedVision = Boolean(brainRes?.usedVision)
    const decision = (canHold && plan.decision === 'hold')
      ? 'hold'
      : (plan.decision === 'discard' ? 'discard' : 'execute')

    if (decision === 'hold') {
      chunkBuffers.set(buf.key, { chunks: nextChunks, updatedAt: nowFn() })
      return {
        ok: true,
        decision: 'hold',
        holdReason: String(plan.holdReason || 'Listening for next chunk…').slice(0, 100),
        transcript: combined,
        heldChunks: nextChunks.map(c => c.text),
        spokenReply: '',
        executed: [],
        undoIds: [],
        openCardId: null,
        usedVision,
      }
    }

    chunkBuffers.delete(buf.key)
    if (decision === 'discard') {
      return {
        ok: true,
        decision: 'discard',
        transcript: combined,
        heldChunks: [],
        spokenReply: '',
        executed: [],
        undoIds: [],
        openCardId: null,
        usedVision,
      }
    }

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
      decision: 'execute',
      transcript: combined,
      heldChunks: [],
      spokenReply: String(plan.spokenReply || executed.map(e => e.label).join(' · ') || 'Done.').slice(0, 220),
      executed,
      undoIds: [...new Set(undoIds)],
      openCardId,
      usedVision,
      brain: brainRes?.brain || 'fallback',
    }
  }

  return { getAutoTabs, executeVoiceCommand, clearChunkBuffer }
}
