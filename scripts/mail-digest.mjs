#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { loadConfig } from '../server/config.js'
import { createLlmClient } from '../server/core/llm.js'
import { createPrefsService } from '../server/core/prefs.js'

const config = loadConfig(process.env)
const featherUrl = (process.env.FEATHER_URL || `http://127.0.0.1:${config.port}`).replace(/\/+$/, '')
const triageBin = process.env.MSGVAULT_TRIAGE_BIN || path.join(config.home, '.local/bin/msgvault-triage')
const triageJson = process.env.MSGVAULT_TRIAGE_JSON || path.join(config.home, '.local/state/msgvault/triage/latest.json')
const stateFile = path.join(config.stateDir, 'mail-digest-state.json')
const force = process.argv.includes('--force')
const dryRun = process.argv.includes('--dry-run')

function readState() {
  try {
    const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    return { seenIds: Array.isArray(data.seenIds) ? data.seenIds : [], lastRunAt: data.lastRunAt || null }
  } catch { return { seenIds: [], lastRunAt: null } }
}

function writeState(next) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 })
  const tmp = `${stateFile}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ seenIds: next.seenIds.slice(-600), lastRunAt: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, stateFile)
}

async function postJson(endpoint, body) {
  const res = await fetch(`${featherUrl}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`${endpoint} HTTP ${res.status}: ${await res.text()}`)
  return res.json()
}

function fallbackDigest(items) {
  const action = items.filter(m => m.score >= 5 && !/receipt|order|uber|google play/i.test(`${m.from} ${m.subject}`)).slice(0, 6)
  const newsletters = items.filter(m => /substack|beehiiv|newsletter|digest|briefing|report/i.test(`${m.from} ${m.from_email} ${m.subject}`)).slice(0, 6)
  return {
    needsAction: action.map(a => ({
      id: a.id != null ? String(a.id) : null,
      headline: `${a.from || 'Email'}: ${a.subject || 'Action needed'}`.slice(0, 80),
      from: a.from || '',
      subject: a.subject || '',
      why: (a.reasons || []).join(', ') || (a.snippet || '').slice(0, 140),
      suggestedAction: 'Review and reply or pay if needed',
    })),
    receiptsNote: `${items.length - action.length} routine receipts/bulk messages filtered silently.`,
    newsletters: newsletters.map(n => ({ source: n.from, title: n.subject, takeaway: (n.snippet || '').slice(0, 140) })),
  }
}

async function synthesize(items, prefsText) {
  const llm = createLlmClient({ gateways: config.llmGateways, home: config.home, env: process.env, timeoutMs: 25_000 })
  const compact = items.slice(0, 80).map(m => ({
    id: m.id,
    sent: (m.sent_at || '').slice(0, 16),
    from: m.from,
    email: m.from_email,
    subject: m.subject,
    snippet: (m.snippet || '').slice(0, 180),
    bucket: m.bucket,
    score: m.score,
  }))
  const system = `You triage emails so the user never has to open Gmail. Each action item becomes its own crisp Inbox card.
Return ONLY valid JSON with keys:
- "needsAction": array of { "id": string|null, "headline": string, "from": string, "subject": string, "why": string, "suggestedAction": string }
  - "headline": 4-8 plain words, outcome-first (e.g. "Juliette requested $300 via Zelle", "Reply to Steve Nix on landscaping")
  - "why": 1 concise sentence (<=140 chars) with key dollar amount / date / context
  - "suggestedAction": short concrete next step (<=90 chars)
  - STRICTLY real action items only: unpaid bills/invoices NOT covered by autopay, real people waiting on a reply, school/family/medical, calendar changes, expiring approvals.
  - NEVER include autopay statements, Uber Eats/DoorDash/Google Play/Amazon receipts, shipping alerts, marketing promos, or FYI alerts with no action required!
- "receiptsNote": short 1-line count/summary of silent receipts & bulk filtered out
- "newsletters": array of { "source": string, "title": string, "takeaway": string } — ONLY genuinely substantive newsletters/reports (skip retail promos & spam), max 5.
${prefsText ? `\nUser preferences:\n${prefsText.slice(0, 1500)}` : ''}`

  try {
    const res = await llm.complete({ system, user: JSON.stringify(compact), maxTokens: 900, temperature: 0.1, json: true })
    const parsed = JSON.parse(res.text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
    return {
      needsAction: Array.isArray(parsed.needsAction) ? parsed.needsAction.slice(0, 8) : [],
      receiptsNote: String(parsed.receiptsNote || '').trim(),
      newsletters: Array.isArray(parsed.newsletters) ? parsed.newsletters.slice(0, 6) : [],
    }
  } catch (err) {
    console.warn(`[mail-digest] LLM fallback: ${err.message}`)
    return fallbackDigest(items)
  }
}

export function buildActionCards(needsAction) {
  return (Array.isArray(needsAction) ? needsAction : [])
    .filter(a => a && (a.headline || a.subject || a.from))
    .map(a => {
      const from = String(a.from || '').trim()
      const subject = String(a.subject || '').trim()
      const why = String(a.why || '').trim()
      const suggested = String(a.suggestedAction || '').trim()
      const headline = String(a.headline || (from && subject ? `${from}: ${subject}` : subject || from)).trim().slice(0, 100)
      const dedupeRaw = a.id ? `id:${a.id}` : `${from.toLowerCase()}|${subject.toLowerCase()}`
      const summaryParts = [
        from && subject ? `**${from}** — ${subject}` : (from || subject),
        why,
      ].filter(Boolean)
      return {
        title: headline,
        chatTitle: from || 'Email',
        summary: summaryParts.join('\n').slice(0, 360),
        question: suggested || null,
        kind: 'needs_you',
        source: 'email',
        dedupeKey: `email:${dedupeRaw.slice(0, 120)}`,
        meta: { from, subject, emailId: a.id ? String(a.id) : null },
      }
    })
}

async function main() {
  if (fs.existsSync(triageBin)) {
    execFileSync(triageBin, [], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
  }
  if (!fs.existsSync(triageJson)) {
    console.log('mail-digest: no msgvault triage data found')
    return
  }
  const payload = JSON.parse(fs.readFileSync(triageJson, 'utf8'))
  const allItems = Array.isArray(payload.items) ? payload.items : []
  const st = readState()
  const seen = new Set(st.seenIds)
  const fresh = force ? allItems : allItems.filter(it => it.id != null && !seen.has(String(it.id)))

  if (!fresh.length) {
    console.log(`mail-digest: no new messages (${allItems.length} already seen)`)
    return
  }

  const prefs = createPrefsService({ wikiDir: config.wikiDir }).readForPrompt()
  const digest = await synthesize(fresh, prefs)
  const actionCards = buildActionCards(digest.needsAction)

  if (dryRun) {
    console.log(JSON.stringify({ freshCount: fresh.length, actionCards, newsletters: digest.newsletters, receiptsNote: digest.receiptsNote }, null, 2))
    return
  }

  // Emit one crisp, individually triageable Inbox card per real email action item.
  // Skip posting empty "no action" cards to Inbox — newsletters go directly to Brief → Read.
  for (const card of actionCards) {
    await postJson('/api/inbox/digest', card)
  }

  if (digest.newsletters.length > 0) {
    const today = new Date().toISOString().slice(0, 10)
    await postJson('/api/brief', {
      bucket: 'read',
      title: `Newsletter Brief (${today})`,
      summary: digest.newsletters.map(n => `${n.source}: ${n.title}`).join(' · ').slice(0, 320),
      takeaways: digest.newsletters.map(n => `${n.source} — ${n.title}: ${n.takeaway}`.slice(0, 260)),
      source: 'mail-digest',
      allowDuplicate: true,
    })
  }

  const nextSeen = [...st.seenIds, ...fresh.map(it => String(it.id))]
  writeState({ seenIds: [...new Set(nextSeen)] })
  console.log(`mail-digest: scanned=${fresh.length} action=${actionCards.length} newsletters=${digest.newsletters.length}`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(`[mail-digest] fatal: ${err.message}`)
    process.exit(1)
  })
}
