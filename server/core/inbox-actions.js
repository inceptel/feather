import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

const OMP_HUH_PROMPT =
  'huh — quick low-effort check-in from Allan (distracted). Clarify the current status in 1 crisp line (<=80 chars) and get everything ready to rock and roll. If this thread is already resolved and needs no further action, reply explicitly: "Nothing to see here — okay to archive."'

const SIMPLE_HUH_PROMPT = 'huh'

function findLatestOmpJsonl(sessionId, ompSessionsDir) {
  if (!sessionId || !ompSessionsDir) return null
  const dir = path.join(ompSessionsDir, sessionId)
  if (!fs.existsSync(dir)) return null
  try {
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().reverse()
    return files.length ? path.join(dir, files[0]) : null
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn(`[inbox-actions] read omp dir ${dir}: ${err.message}`)
    return null
  }
}

function extractOmpUserText(record) {
  if (record?.type !== 'message' || record?.message?.role !== 'user') return ''
  const c = record.message.content
  if (typeof c === 'string') return c.trim()
  if (Array.isArray(c)) {
    return c.filter(b => b?.type === 'text' && b.text).map(b => b.text).join('\n').trim()
  }
  return ''
}

/**
 * Retracts the last matching user turn (and any subsequent assistant lines after it)
 * from an OMP session JSONL atomically. OMP-only capability.
 */
export function retractOmpUserTurn(jsonlPath, matchText) {
  if (!jsonlPath || !fs.existsSync(jsonlPath)) {
    return { retracted: false, reason: 'transcript_missing' }
  }
  const raw = fs.readFileSync(jsonlPath, 'utf8')
  const hadTrailingNewline = raw.endsWith('\n')
  const lines = raw.split('\n')
  if (hadTrailingNewline) lines.pop()

  const target = String(matchText || '').trim()
  let cutIdx = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line)
      const txt = extractOmpUserText(parsed)
      if (!txt) continue
      if (!target || txt === target || txt.includes(target)) {
        cutIdx = i
        break
      }
    } catch { /* skip non-JSON line */ }
  }
  if (cutIdx < 0) return { retracted: false, reason: 'turn_not_found' }

  const kept = lines.slice(0, cutIdx)
  const nextBody = kept.length ? kept.join('\n') + '\n' : ''
  const tmp = `${jsonlPath}.reroute-${process.pid}-${Date.now()}.tmp`
  fs.writeFileSync(tmp, nextBody, { mode: 0o600 })
  fs.renameSync(tmp, jsonlPath)
  return { retracted: true, removedCount: lines.length - cutIdx }
}

function scoreCandidates(text, cards, sessions) {
  const q = String(text || '').toLowerCase()
  const tokens = q.split(/[^a-z0-9]+/).filter(t => t.length > 2)
  const seen = new Map()

  const addCandidate = (id, title, agent, hay, boost = 0) => {
    if (!id) return
    let score = boost
    const low = String(hay || '').toLowerCase()
    for (const t of tokens) {
      if (low.includes(t)) score += t.length >= 5 ? 3 : 2
    }
    const prev = seen.get(id)
    if (!prev || score > prev.score) {
      seen.set(id, { sessionId: id, title: title || id.slice(0, 8), agent: agent || 'agy', score })
    }
  }

  for (const c of cards || []) {
    if (c.archived || !c.sessionId) continue
    addCandidate(c.sessionId, c.chatTitle || c.headline, c.agent, `${c.chatTitle} ${c.headline} ${c.summary} ${c.question || ''}`, 1)
  }
  for (const s of sessions || []) {
    if (s.archived || s.isSidecarPeer) continue
    addCandidate(s.id, s.title, s.agent, s.title, 0)
  }

  return [...seen.values()].sort((a, b) => b.score - a.score)
}

export function createInboxActions({
  inbox,
  chats,
  chatsState,
  llm,
  ompSessionsDir,
  defaultRouteAgent = 'omp',
}) {
  async function huhAll({ ids = null, limit = 20 } = {}) {
    const idSet = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null
    const active = inbox.list({ includeArchived: false })
    const targets = active.filter(c => {
      if (idSet) return idSet.has(c.id)
      return Boolean(c.sessionId) && (c.source === 'chat' || !c.source)
    }).slice(0, Math.max(1, Math.min(50, Number(limit) || 20)))

    const results = []
    for (const card of targets) {
      const entry = card.sessionId ? chatsState.read()[card.sessionId] : null
      const agent = entry?.agent || card.agent || 'claude'
      const prompt = agent === 'omp' ? OMP_HUH_PROMPT : SIMPLE_HUH_PROMPT
      try {
        if (card.sessionId) {
          await chats.sendToChat(card.sessionId, prompt)
          inbox.mark(card.id, { lastHuhAt: Date.now() })
          results.push({ id: card.id, sessionId: card.sessionId, title: card.chatTitle || card.headline, agent, sent: agent === 'omp' ? 'omp_huh_skill' : 'huh', ok: true })
        }
      } catch (err) {
        results.push({ id: card.id, sessionId: card.sessionId, title: card.chatTitle || card.headline, agent, ok: false, error: err.message })
      }
    }
    return { ok: true, count: results.filter(r => r.ok).length, results }
  }

  async function routeMessage({ text, preferredAgent = defaultRouteAgent } = {}) {
    const clean = String(text || '').trim()
    if (!clean) throw httpError(400, 'message text is required')

    const cards = inbox.list({ includeArchived: false })
    const sessions = chats.listSessions ? chats.listSessions({ limit: 40 }) : []
    const ranked = scoreCandidates(clean, cards, sessions)
    const top = ranked.slice(0, 5)
    let chosen = top[0] && top[0].score >= 4 ? top[0] : null
    let confidence = chosen ? Math.min(96, 58 + chosen.score * 6) : 82

    // Optional lightweight LLM tie-breaker when candidate score is ambiguous
    if (!chosen && top.length && top[0].score >= 2 && llm?.complete) {
      try {
        const listStr = top.map((c, i) => `${i + 1}. [${c.sessionId}] ${c.title} (${c.agent})`).join('\n')
        const res = await llm.complete({
          system: 'Route a short user text to either one matching existing chat ID or "new". Return ONLY JSON: {"sessionId":"<id or new>","confidence":0-100}. Prefer "new" unless clearly continuing an existing topic.',
          user: `Message: ${clean}\n\nCandidate chats:\n${listStr}`,
          maxTokens: 90,
          temperature: 0.1,
          json: true,
          timeoutMs: 6000,
        })
        const parsed = JSON.parse(res.text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
        if (parsed?.sessionId && parsed.sessionId !== 'new') {
          const hit = top.find(c => c.sessionId === parsed.sessionId)
          if (hit) {
            chosen = hit
            confidence = Math.max(50, Math.min(99, Number(parsed.confidence) || 75))
          }
        }
      } catch { /* fall back to keyword decision */ }
    }

    if (chosen) {
      await chats.sendToChat(chosen.sessionId, clean)
      const entry = chatsState.read()[chosen.sessionId]
      const agent = entry?.agent || chosen.agent || 'agy'
      return {
        ok: true,
        mode: 'existing',
        targetSessionId: chosen.sessionId,
        targetTitle: chosen.title,
        targetAgent: agent,
        text: clean,
        confidence,
        rerouteSupported: agent === 'omp',
        candidates: top.filter(c => c.sessionId !== chosen.sessionId).slice(0, 4),
      }
    }

    const title = clean.length <= 56 ? clean : clean.slice(0, 53).trimEnd() + '…'
    const created = await chats.createChat({ agent: preferredAgent, title, prompt: clean })
    const agent = created.agent || preferredAgent
    return {
      ok: true,
      mode: 'new',
      targetSessionId: created.id,
      targetTitle: created.title || title,
      targetAgent: agent,
      text: clean,
      confidence,
      rerouteSupported: agent === 'omp',
      candidates: top.slice(0, 4),
    }
  }

  async function rerouteOmpTurn({ fromSessionId, toSessionId = null, text, spawnNew = false } = {}) {
    const clean = String(text || '').trim()
    if (!fromSessionId) throw httpError(400, 'fromSessionId is required')
    if (!clean) throw httpError(400, 'text is required')
    const fromEntry = chatsState.read()[fromSessionId]
    if (!fromEntry) throw httpError(404, 'source session not found')
    if (fromEntry.agent !== 'omp') {
      throw httpError(400, 'JSON reroute is only supported for OMP sessions')
    }

    try { await chats.interruptChat?.(fromSessionId) } catch { /* best-effort interrupt */ }
    const jsonlPath = findLatestOmpJsonl(fromSessionId, ompSessionsDir)
    const retraction = retractOmpUserTurn(jsonlPath, clean)

    let targetId = toSessionId
    let targetTitle = ''
    let targetAgent = 'omp'
    if (spawnNew || !targetId) {
      const title = clean.length <= 56 ? clean : clean.slice(0, 53).trimEnd() + '…'
      const created = await chats.createChat({ agent: 'omp', title, prompt: clean })
      targetId = created.id
      targetTitle = created.title || title
      targetAgent = created.agent || 'omp'
    } else {
      const toEntry = chatsState.read()[targetId]
      if (!toEntry) throw httpError(404, 'target session not found')
      await chats.sendToChat(targetId, clean)
      targetTitle = toEntry.title || targetId.slice(0, 8)
      targetAgent = toEntry.agent || 'agy'
    }

    return {
      ok: true,
      fromSessionId,
      toSessionId: targetId,
      targetTitle,
      targetAgent,
      retraction,
      rerouteSupported: targetAgent === 'omp',
    }
  }

  return { huhAll, routeMessage, rerouteOmpTurn }
}

export function renderInboxPwaHtml(staticDir) {
  const htmlPath = path.join(staticDir, 'index.html')
  let html = fs.readFileSync(htmlPath, 'utf8')
  html = html
    .replace(/<meta name="apple-mobile-web-app-status-bar-style"[^>]*>/, '<meta name="apple-mobile-web-app-status-bar-style" content="default" />')
    .replace(/<meta name="apple-mobile-web-app-title"[^>]*>/, '<meta name="apple-mobile-web-app-title" content="Feather Inbox" />')
    .replace(/<meta name="theme-color"[^>]*>/, '<meta name="theme-color" content="#f4f5f7" />')
    .replace(/<link rel="manifest"[^>]*>/, '<link rel="manifest" href="./inbox-manifest.json" />')
    .replace(/<title>[^<]*<\/title>/, '<title>Feather Inbox</title>')
  return html
}
