import fs from 'node:fs'
import path from 'node:path'
import { createJsonState, isRecord } from '../state.js'

const MAX_RAW_ENTRIES = 80
const MAX_SUMMARY_CHARS = 2400
const MAX_EXTRACT_INPUT_CHARS = 12_000

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g,
  /\b(?:sk-[a-zA-Z0-9_-]{20,}|sk-ant-[a-zA-Z0-9_-]{20,}|sk-or-v1-[a-f0-9]{20,}|gh[opsu]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"']{12,}/gi,
]

export function redactMemorySecrets(text) {
  let out = String(text || '')
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, prefix) => (typeof prefix === 'string' ? `${prefix}[REDACTED]` : '[REDACTED]'))
  }
  return out
}

function parseJsonLoose(raw) {
  const cleaned = String(raw || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
  return JSON.parse(cleaned)
}

function compactTranscript(messages) {
  const lines = []
  for (const m of messages || []) {
    const text = (m.content || [])
      .filter(b => b.type === 'text' && b.text)
      .map(b => b.text.trim())
      .filter(Boolean)
      .join('\n')
    if (!text) continue
    const role = m.role === 'user' ? 'HUMAN' : 'AGENT'
    lines.push(`${role}: ${text.slice(0, 1200)}`)
  }
  return lines.join('\n\n').slice(-MAX_EXTRACT_INPUT_CHARS)
}

const STAGE1_SYSTEM = `Memory Stage-1 extractor (OMP local + Sharpshooter decision rules).
Return ONLY strict JSON with no markdown fences:
{
  "rollout_summary": "string",
  "raw_memory": "string",
  "decisions": [{ "kind": "architecture|product|constraint|rejected|correction", "statement": "string", "friction": "corrective|regression|subtle|normal" }]
}
Rules:
- Extract ONLY durable, reusable knowledge: explicit HUMAN decisions, constraints, rejected approaches, corrections (including short replies like "1", "yes", "drop X" resolved via prior context), workflows, and resolved technical pitfalls.
- Timeless normative statements only (no commit hashes, line numbers, or transient current-task chatter).
- Never include secrets, tokens, passwords, or private credentials.
- If the conversation has no durable signal, return {"rollout_summary":"","raw_memory":"","decisions":[]}.`

const STAGE2_SYSTEM = `Memory Stage-2 consolidator.
Merge the existing MEMORY.md with new extracted raw memories and decisions.
Return ONLY strict JSON with no markdown fences:
{
  "memory_md": "string",
  "memory_summary": "string"
}
Rules:
- memory_md: clean, scannable Markdown long-term memory organized by topic/project (Decisions, Constraints, Rejected Approaches, Workflows & Pitfalls). Preserve valid prior facts; prune stale, duplicate, or contradicted items.
- memory_summary: compact prompt-time cheat sheet (<= 220 words, bulleted) containing ONLY broadly applicable, lasting user/server facts and cross-chat preferences. Do NOT put narrow single-repo sprint details, PR-triage mechanics, or one-off shopping/measurement trivia into memory_summary (keep project-specific details in memory_md or repo AGENTS.md instead).
- Never invent facts or include secrets. Treat memory as advisory heuristics.`

/**
 * OMP-inspired 2-stage local Markdown memory pipeline:
 *   Stage 1: 1-shot extraction of durable decisions & signal from idle/finished chats.
 *   Stage 2: periodic consolidation into ~/wiki/MEMORY.md + ~/wiki/memory_summary.md.
 *   Read path: memory_summary.md injected into new chat system prompts across all 4 harnesses.
 */
export function createMemoryService({ file, wikiDir, llm, listRecentSessions, getMessages, onConsolidated = () => {} }) {
  const memoryMdPath = path.join(wikiDir, 'MEMORY.md')
  const summaryMdPath = path.join(wikiDir, 'memory_summary.md')
  const state = createJsonState({
    file,
    defaultValue: () => ({ processed: {}, raw: [], lastConsolidatedAt: 0, dirty: false }),
    validate: d => isRecord(d) && isRecord(d.processed) && Array.isArray(d.raw),
  })
  let busy = false

  function readSummary() {
    try {
      const txt = fs.readFileSync(summaryMdPath, 'utf8').trim()
      return txt.slice(0, MAX_SUMMARY_CHARS)
    } catch { return '' }
  }

  function readMemory() {
    try { return fs.readFileSync(memoryMdPath, 'utf8').trim() }
    catch { return '' }
  }

  function writeAtomic(fpath, content) {
    fs.mkdirSync(path.dirname(fpath), { recursive: true })
    const tmp = `${fpath}.tmp-${process.pid}`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, fpath)
  }

  async function extractSession(session) {
    const cur = state.read()
    const updatedMs = Date.parse(session.updatedAt || '') || 0
    if (cur.processed[session.id] && cur.processed[session.id] >= updatedMs) return { skipped: true }

    const { messages } = getMessages(session.id, 40, 0)
    const transcript = compactTranscript(messages)
    if (transcript.length < 80) {
      state.update(d => ({ ...d, processed: { ...d.processed, [session.id]: updatedMs || Date.now() } }))
      return { skipped: true }
    }

    const userPrompt = `Chat title: ${session.title || 'Untitled'}\nProject folder: ${session.cwd || ''}\n\nTranscript:\n${redactMemorySecrets(transcript)}`
    const res = await llm.complete({ system: STAGE1_SYSTEM, user: userPrompt, maxTokens: 650, temperature: 0.1, json: true, timeoutMs: 45_000 })
    const parsed = parseJsonLoose(res.text)
    const rolloutSummary = redactMemorySecrets(String(parsed.rollout_summary || '').trim())
    const rawMemory = redactMemorySecrets(String(parsed.raw_memory || '').trim())
    const decisions = Array.isArray(parsed.decisions)
      ? parsed.decisions
          .filter(x => x && typeof x.statement === 'string' && x.statement.trim())
          .slice(0, 12)
          .map(x => ({
            kind: String(x.kind || 'product').slice(0, 24),
            statement: redactMemorySecrets(x.statement.trim()).slice(0, 240),
            friction: String(x.friction || 'normal').slice(0, 20),
          }))
      : []

    const hasSignal = Boolean(rolloutSummary || rawMemory || decisions.length)
    state.update(d => {
      const processed = { ...d.processed, [session.id]: updatedMs || Date.now() }
      if (!hasSignal) return { ...d, processed }
      const entry = {
        sessionId: session.id,
        title: session.title || session.id.slice(0, 8),
        cwd: session.cwd || '',
        at: Date.now(),
        rolloutSummary,
        rawMemory,
        decisions,
      }
      const raw = [...d.raw.filter(r => r.sessionId !== session.id), entry].slice(-MAX_RAW_ENTRIES)
      return { ...d, processed, raw, dirty: true }
    })
    return { extracted: hasSignal, gateway: res.gateway }
  }

  async function consolidate({ force = false, maxExtract = 6 } = {}) {
    if (busy) return { ok: true, busy: true }
    busy = true
    try {
      // Stage 1: extract from up to maxExtract recent updated sessions
      const recent = (listRecentSessions?.() || []).slice(0, 20)
      let extractedCount = 0
      let attempted = 0
      for (const s of recent) {
        if (attempted >= maxExtract) break
        const cur = state.read()
        const updatedMs = Date.parse(s.updatedAt || '') || 0
        if (cur.processed[s.id] && cur.processed[s.id] >= updatedMs) continue
        attempted++
        try {
          const r = await extractSession(s)
          if (r.extracted) extractedCount++
        } catch (err) {
          console.warn(`[memory] stage1 failed for ${s.id.slice(0, 8)}: ${err.message}`)
        }
      }

      const snap = state.read()
      if (!force && !snap.dirty) return { ok: true, extractedCount, consolidated: false, rawCount: snap.raw.length }
      if (!snap.raw.length) return { ok: true, extractedCount, consolidated: false, rawCount: 0 }

      // Stage 2: consolidate into ~/wiki/MEMORY.md + ~/wiki/memory_summary.md
      const existingMd = readMemory()
      const corpus = snap.raw.slice(-30).map(r => {
        const decs = (r.decisions || []).map(d => `- [${d.kind}/${d.friction}] ${d.statement}`).join('\n')
        return `### ${r.title} (${r.cwd || 'general'})\n${r.rolloutSummary}\n${r.rawMemory}\n${decs}`.trim()
      }).join('\n\n---\n\n').slice(0, 14_000)

      const userPrompt = `Existing MEMORY.md:\n${existingMd || '(empty)'}\n\nNew extracted memories:\n${corpus}`
      const res = await llm.complete({ system: STAGE2_SYSTEM, user: userPrompt, maxTokens: 1600, temperature: 0.1, json: true, timeoutMs: 60_000 })
      const parsed = parseJsonLoose(res.text)
      const memoryMd = redactMemorySecrets(String(parsed.memory_md || '').trim())
      const memorySummary = redactMemorySecrets(String(parsed.memory_summary || '').trim())
      if (!memoryMd && !memorySummary) return { ok: false, error: 'empty consolidation output' }

      if (memoryMd) writeAtomic(memoryMdPath, memoryMd.endsWith('\n') ? memoryMd : `${memoryMd}\n`)
      if (memorySummary) writeAtomic(summaryMdPath, memorySummary.endsWith('\n') ? memorySummary : `${memorySummary}\n`)

      state.update(d => ({ ...d, lastConsolidatedAt: Date.now(), dirty: false }))
      onConsolidated({ extractedCount, rawCount: snap.raw.length, gateway: res.gateway })
      return { ok: true, extractedCount, consolidated: true, rawCount: snap.raw.length, gateway: res.gateway }
    } finally {
      busy = false
    }
  }

  function status() {
    const d = state.read()
    return {
      hasMemory: fs.existsSync(memoryMdPath),
      hasSummary: fs.existsSync(summaryMdPath),
      rawCount: d.raw.length,
      processedCount: Object.keys(d.processed).length,
      lastConsolidatedAt: d.lastConsolidatedAt || 0,
      dirty: Boolean(d.dirty),
      busy,
    }
  }

  return { readSummary, readMemory, extractSession, consolidate, status }
}
