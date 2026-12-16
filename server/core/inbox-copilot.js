// Gemini Inbox Triage Co-Pilot state, suggestion validation, feedback memory, and background runner.
// NEVER sends replies or archives cards itself — only attaches ready-to-approve suggestions onto open cards.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { httpError } from '../config.js'

const VALID_ACTIONS = new Set(['archive', 'snooze', 'reply', 'list', 'huh'])
const VALID_SNOOZE = new Set(['4h', 'evening', 'tomorrow', 'weekend', 'week', 'month', 'someday'])
const VALID_BUCKETS = new Set(['read', 'buy', 'watch'])

export function normalizeSuggestion(raw, { forCardUpdatedAt = 0, now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const action = String(raw.action || '').trim().toLowerCase()
  if (!VALID_ACTIONS.has(action)) return null
  const label = String(raw.label || '').trim().slice(0, 68)
  const reason = String(raw.reason || '').trim().slice(0, 220)
  const draft = action === 'reply' ? String(raw.draft || '').trim().slice(0, 600) : ''
  const snoozePreset = action === 'snooze' && VALID_SNOOZE.has(String(raw.snoozePreset || ''))
    ? String(raw.snoozePreset)
    : (action === 'snooze' ? 'weekend' : null)
  const listBucket = action === 'list' && VALID_BUCKETS.has(String(raw.listBucket || ''))
    ? String(raw.listBucket)
    : (action === 'list' ? 'read' : null)
  const confNum = Number(raw.confidence)
  const confidence = Number.isFinite(confNum) ? Math.max(0, Math.min(1, Math.round(confNum * 100) / 100)) : 0.75
  const defaultLabel = action === 'archive'
    ? 'Archive'
    : action === 'snooze'
      ? `Snooze → ${snoozePreset}`
      : action === 'list'
        ? `Save to ${listBucket?.toUpperCase()}`
        : action === 'huh'
          ? 'Send “huh”'
          : 'Send draft reply'
  return {
    action,
    label: label || defaultLabel,
    reason,
    draft: draft || null,
    snoozePreset,
    listBucket,
    confidence,
    model: String(raw.model || 'gemini-agy').slice(0, 40),
    forCardUpdatedAt: Number(raw.forCardUpdatedAt) || forCardUpdatedAt || 0,
    updatedAt: now,
  }
}

export function createInboxCopilotService({
  inbox,
  stateDir,
  scriptPath,
  port = 4875,
  nowFn = () => Date.now(),
}) {
  const feedbackFile = path.join(stateDir, 'inbox-copilot-feedback.jsonl')
  let runningProc = null
  let lastRunAt = 0
  let lastFinishedAt = 0
  let lastError = null

  function saveSuggestions(items) {
    if (!Array.isArray(items)) throw httpError(400, 'suggestions array is required')
    const cards = new Map(inbox.list({ includeArchived: true }).map(c => [c.id, c]))
    const saved = []
    const now = nowFn()
    for (const item of items.slice(0, 120)) {
      const cardId = String(item?.cardId || item?.id || '').trim()
      const card = cards.get(cardId)
      if (!card) continue
      const suggestion = item?.clear
        ? null
        : normalizeSuggestion(item?.suggestion || item, { forCardUpdatedAt: card.updatedAt || 0, now })
      if (!item?.clear && !suggestion) continue
      inbox.mark(cardId, { suggestion })
      saved.push({ cardId, action: suggestion?.action || null })
    }
    return { ok: true, count: saved.length, saved }
  }

  function recordFeedback({ cardId = '', cardTitle = '', suggestedAction = '', userAction = '', accepted = true, note = '' } = {}) {
    const entry = {
      at: new Date(nowFn()).toISOString(),
      cardId: String(cardId).slice(0, 64),
      cardTitle: String(cardTitle).slice(0, 90),
      suggestedAction: String(suggestedAction).slice(0, 24),
      userAction: String(userAction).slice(0, 24),
      accepted: Boolean(accepted),
      note: String(note || '').slice(0, 140),
    }
    fs.mkdirSync(path.dirname(feedbackFile), { recursive: true })
    fs.appendFileSync(feedbackFile, `${JSON.stringify(entry)}\n`, 'utf8')
    return { ok: true, entry }
  }

  function readRecentFeedback(limit = 30) {
    try {
      const lines = fs.readFileSync(feedbackFile, 'utf8').split('\n').filter(Boolean)
      return lines.slice(-Math.max(1, Math.min(100, limit))).map(l => {
        try { return JSON.parse(l) } catch { return null }
      }).filter(Boolean)
    } catch {
      return []
    }
  }

  function status() {
    const active = inbox.list({ includeArchived: false }).filter(c => !(c.snoozedUntil && c.snoozedUntil > nowFn()))
    const prepped = active.filter(c => c.suggestion && (!c.suggestion.forCardUpdatedAt || c.suggestion.forCardUpdatedAt >= (c.updatedAt || 0)))
    return {
      running: Boolean(runningProc),
      activeCount: active.length,
      preppedCount: prepped.length,
      pendingCount: Math.max(0, active.length - prepped.length),
      lastRunAt,
      lastFinishedAt,
      lastError,
    }
  }

  function triggerRun({ force = false, limit = 50 } = {}) {
    if (runningProc) return { ok: true, started: false, ...status() }
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      throw httpError(500, 'inbox copilot script not found')
    }
    lastRunAt = nowFn()
    lastError = null
    const args = [scriptPath, '--base-url', `http://127.0.0.1:${port}`, '--limit', String(limit)]
    if (force) args.push('--force')
    const proc = spawn(process.execPath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env },
    })
    runningProc = proc
    let errBuf = ''
    proc.stderr?.on('data', d => { errBuf = (errBuf + String(d)).slice(-400) })
    proc.on('exit', (code) => {
      if (runningProc === proc) runningProc = null
      lastFinishedAt = nowFn()
      if (code !== 0) lastError = errBuf.trim() || `copilot exited with code ${code}`
    })
    proc.on('error', (err) => {
      if (runningProc === proc) runningProc = null
      lastFinishedAt = nowFn()
      lastError = err.message
    })
    return { ok: true, started: true, ...status() }
  }

  return { saveSuggestions, recordFeedback, readRecentFeedback, status, triggerRun }
}
