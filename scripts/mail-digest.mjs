#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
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
    headline: action.length ? `Email: ${action.length} item${action.length === 1 ? '' : 's'} need action` : `Email clear (${items.length} scanned)`,
    summary: action.length
      ? action.map(a => `${a.from}: ${a.subject}`).slice(0, 3).join(' · ')
      : `Scanned ${items.length} recent messages; no urgent human replies or bills found.`,
    needsAction: action.map(a => ({ from: a.from, subject: a.subject, why: (a.reasons || []).join(', '), suggestedAction: 'Review and reply or pay if needed' })),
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
  const system = `You produce a crisp, zero-fluff email & newsletter brief so the user never has to open Gmail.
Return ONLY valid JSON with keys:
- "headline": 4-8 plain words (e.g. "2 bills due, 1 reply needed" or "Inbox clear · 3 newsletter takeaways")
- "summary": max 2 crisp sentences (<=220 chars)
- "needsAction": array of { "from": string, "subject": string, "why": string, "suggestedAction": string } — STRICTLY real action items (unpaid bills/invoices, human replies, family/school/medical, expiring approvals). NEVER include Uber Eats/DoorDash/Google Play/Amazon order receipts, shipping alerts, or promotional ads!
- "receiptsNote": short 1-line count/summary of silent receipts & bulk filtered out
- "newsletters": array of { "source": string, "title": string, "takeaway": string } — ONLY genuinely substantive newsletters/reports (skip retail promos & spam), max 5.
${prefsText ? `\nUser preferences:\n${prefsText.slice(0, 1500)}` : ''}`

  try {
    const res = await llm.complete({ system, user: JSON.stringify(compact), maxTokens: 750, temperature: 0.1, json: true })
    const parsed = JSON.parse(res.text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
    return {
      headline: String(parsed.headline || '').trim() || fallbackDigest(items).headline,
      summary: String(parsed.summary || '').trim() || fallbackDigest(items).summary,
      needsAction: Array.isArray(parsed.needsAction) ? parsed.needsAction.slice(0, 8) : [],
      receiptsNote: String(parsed.receiptsNote || '').trim(),
      newsletters: Array.isArray(parsed.newsletters) ? parsed.newsletters.slice(0, 6) : [],
    }
  } catch (err) {
    console.warn(`[mail-digest] LLM fallback: ${err.message}`)
    return fallbackDigest(items)
  }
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

  const detailLines = [
    digest.summary,
    '',
    ...(digest.needsAction.length
      ? ['Needs action:', ...digest.needsAction.map(a => `- ${a.from} — ${a.subject} (${a.why}) → ${a.suggestedAction}`)]
      : ['Needs action: none.']),
    digest.receiptsNote ? `\nFiltered silently: ${digest.receiptsNote}` : '',
    digest.newsletters.length ? `\nNewsletters saved to Brief → Read: ${digest.newsletters.length}` : '',
  ].filter(Boolean).join('\n')

  if (dryRun) {
    console.log(JSON.stringify({ freshCount: fresh.length, digest }, null, 2))
    return
  }

  await postJson('/api/inbox/digest', {
    title: digest.headline,
    summary: detailLines,
    kind: digest.needsAction.length > 0 ? 'needs_you' : 'digest',
  })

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
  console.log(`mail-digest: scanned=${fresh.length} action=${digest.needsAction.length} newsletters=${digest.newsletters.length}`)
}

main().catch(err => {
  console.error(`[mail-digest] fatal: ${err.message}`)
  process.exit(1)
})
