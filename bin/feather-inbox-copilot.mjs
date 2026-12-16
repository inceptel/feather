#!/usr/bin/env node
// Gemini (agy) Inbox Triage Co-Pilot worker.
// Iterates open Feather Inbox cards, checks PREFS.md + MEMORY.md + session history via Feather API,
// and attaches ready-to-approve suggested moves (archive / snooze / reply draft / list) onto each card.
// NEVER replies, sends messages, or archives cards on its own.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const HOME = process.env.HOME || '/home/user'
const args = process.argv.slice(2)
const argVal = (flag, dflt) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const BASE_URL = argVal('--base-url', 'http://127.0.0.1:4875').replace(/\/+$/, '')
const LIMIT = Math.max(1, Math.min(80, Number(argVal('--limit', '50')) || 50))
const BATCH_SIZE = Math.max(1, Math.min(25, Number(argVal('--batch', '20')) || 20))
const FORCE = args.includes('--force')
const AGY_BIN = process.env.AGY_BIN || path.join(HOME, '.local/bin/agy')

async function apiJson(route, init) {
  const res = await fetch(`${BASE_URL}${route}`, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${route} HTTP ${res.status}: ${data.error || ''}`)
  return data
}

function readTail(filePath, maxChars = 4000) {
  try {
    const txt = fs.readFileSync(filePath, 'utf8')
    return txt.length <= maxChars ? txt : txt.slice(-maxChars)
  } catch {
    return ''
  }
}

function extractJsonArray(raw) {
  const text = String(raw || '').trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : text
  const start = candidate.indexOf('[')
  const end = candidate.lastIndexOf(']')
  if (start >= 0 && end > start) {
    return JSON.parse(candidate.slice(start, end + 1))
  }
  const objStart = candidate.indexOf('{')
  const objEnd = candidate.lastIndexOf('}')
  if (objStart >= 0 && objEnd > objStart) {
    const obj = JSON.parse(candidate.slice(objStart, objEnd + 1))
    if (Array.isArray(obj.suggestions)) return obj.suggestions
  }
  throw new Error('Could not parse JSON array from Gemini output')
}

function runAgyPrompt(prompt, timeoutMs = 240_000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(AGY_BIN, [
      '-p', prompt,
      '--dangerously-skip-permissions',
      '--disable-slash-commands',
      '--effort', 'medium',
      '--print-timeout', `${Math.ceil(timeoutMs / 1000)}s`,
    ], {
      cwd: path.join(HOME, 'projects/feather-v3'),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', d => { stdout += String(d) })
    proc.stderr.on('data', d => { stderr += String(d) })
    const timer = setTimeout(() => {
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
      reject(new Error(`agy timed out after ${timeoutMs}ms`))
    }, timeoutMs + 5000)
    proc.on('error', (err) => { clearTimeout(timer); reject(err) })
    proc.on('exit', (code) => {
      clearTimeout(timer)
      if (code !== 0) reject(new Error(`agy exited ${code}: ${stderr.slice(-300) || stdout.slice(-300)}`))
      else resolve(stdout)
    })
  })
}

async function runBatch(batch, prefsText, memText, feedbackList) {
  const cardLines = batch.map((c, idx) => ({
    n: idx + 1,
    cardId: c.id,
    source: c.source,
    agent: c.agent || null,
    sessionId: c.sessionId || null,
    chatTitle: c.chatTitle || '',
    headline: c.headline || '',
    summary: String(c.summary || '').slice(0, 320),
    question: c.question || null,
    updatedAt: c.updatedAt,
  }))

  const prompt = `You are Allan's personal Inbox Triage Co-Pilot (running on Gemini). Allan is overwhelmed by inbox clutter and needs you to do the heavy thinking for EVERY card below and prepare the single best 1-tap suggested move.

STRICT SAFETY RULES:
- READ-ONLY! NEVER call POST/DELETE/PUT on Feather, NEVER send messages to chats, NEVER archive or modify any card.
- You MAY use curl (GET only) to inspect any chat's recent messages or search ALL of Allan's session history when context helps:
  - Read a card's chat transcript: curl -sS "${BASE_URL}/api/sessions/<sessionId>/messages?limit=10"
  - Search ALL session history (SQLite FTS5): curl -sS "${BASE_URL}/api/sessions?q=<url-encoded-query>&limit=6"
- Be smart & fast: only inspect transcripts / search history for cards where context genuinely matters (skip researching obvious automated alerts/receipts/duplicates).

ALLAN'S PREFERENCES (/home/user/wiki/PREFS.md):
${prefsText || '(none)'}

RECENT MEMORY SUMMARY:
${memText || '(none)'}

RECENT CO-PILOT FEEDBACK (what Allan accepted/dismissed before):
${feedbackList.length ? JSON.stringify(feedbackList) : '(none yet)'}

HOW TO DECIDE FOR EACH CARD:
1. "archive" (confidence 0.88–0.99): already resolved chats, automated notifications (Rachio, Twilio, security/login/password pings, receipts, marketing, promos), OR duplicate emails/cards covering the exact same thread (keep only the single newest card active, mark duplicates "Archive · duplicate").
2. "snooze" (snoozePreset: "weekend"|"week"|"tomorrow"|"someday"): nagging low-energy admin chores Allan doesn't want to deal with right now (e.g. HOA bank signers while waiting on other things, non-urgent paperwork, things waiting on someone else).
3. "list" (listBucket: "read"|"buy"|"watch"): articles, newsletters, products/gear finds, movies/books/podcasts per PREFS.md.
4. "reply": real human waiting on a reply OR an active AI chat genuinely waiting on Allan's next prompt/decision. Write the EXACT best ready-to-send "draft" in Allan's voice (lowercase, brief, direct, natural — or the crisp next prompt for that AI agent!).
5. "huh": only if an open chat looks stale/unclear and a low-effort check-in makes sense.

CARDS TO PREP (${batch.length}):
${JSON.stringify(cardLines, null, 2)}

OUTPUT FORMAT:
Return ONLY a valid JSON array (no prose before or after, no markdown commentary) with ONE object per cardId:
[
  {
    "cardId": "exact cardId",
    "action": "archive" | "snooze" | "reply" | "list" | "huh",
    "label": "Short 2-5 word button label, e.g. 'Archive · already done' or 'Snooze → Weekend' or 'Reply: confirm zoom'",
    "reason": "1 crisp sentence explaining why (mention session history findings if you checked!)",
    "draft": "only when action is reply: exact ready-to-send prompt/reply in Allan's voice",
    "snoozePreset": "weekend|week|tomorrow|someday (only when action is snooze)",
    "listBucket": "read|buy|watch (only when action is list)",
    "confidence": 0.95
  }
]`

  const rawOut = await runAgyPrompt(prompt)
  const parsed = extractJsonArray(rawOut)
  return parsed.map(item => ({ ...item, model: 'gemini-agy' }))
}

async function main() {
  const now = Date.now()
  const data = await apiJson('/api/inbox')
  const active = (data.cards || []).filter(c => !c.archived && !(c.snoozedUntil && c.snoozedUntil > now))
  const pending = active
    .filter(c => FORCE || !c.suggestion || (c.suggestion.forCardUpdatedAt || 0) < (c.updatedAt || 0))
    .slice(0, LIMIT)

  if (!pending.length) {
    console.log(JSON.stringify({ ok: true, active: active.length, pending: 0, updated: 0 }))
    return
  }

  const prefsText = readTail(path.join(HOME, 'wiki/PREFS.md'), 3500)
  const memText = readTail(path.join(HOME, 'wiki/memory_summary.md'), 2800) || readTail(path.join(HOME, 'wiki/MEMORY.md'), 2800)
  const fb = await apiJson('/api/inbox/copilot/feedback?limit=30').catch(() => ({ feedback: [] }))

  let totalUpdated = 0
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE)
    const suggestions = await runBatch(batch, prefsText, memText, fb.feedback || [])
    const res = await apiJson('/api/inbox/suggestions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suggestions }),
    })
    totalUpdated += res.count || 0
  }

  console.log(JSON.stringify({ ok: true, active: active.length, pending: pending.length, updated: totalUpdated }))
}

main().catch((err) => {
  console.error(`[inbox-copilot] ${err?.stack || err?.message || err}`)
  process.exit(1)
})
