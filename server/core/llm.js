import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readKeyvaultKey } from '../config.js'

function expandHome(p, home) {
  if (!p) return ''
  return p.startsWith('~/') ? path.join(home, p.slice(2)) : p
}

function resolveGatewayToken(gw, home, env) {
  if (gw.token) return gw.token
  if (gw.tokenFile) {
    try { return fs.readFileSync(expandHome(gw.tokenFile, home), 'utf8').trim() || null } catch { return null }
  }
  if (gw.tokenEnv) return readKeyvaultKey(gw.tokenEnv, home, env)
  return null
}

/**
 * Generic pluggable OpenAI-compatible 1-shot completion client.
 * Tries each gateway in order; first healthy response wins.
 */
export function createLlmClient({ gateways = [], home = os.homedir(), env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  async function complete({ system, user, maxTokens = 260, temperature = 0.2, json = true, timeoutMs: reqTimeoutMs = null }) {
    const errors = []
    for (const gw of gateways) {
      if (!gw?.url || !gw?.model) continue
      const token = resolveGatewayToken(gw, home, env)
      if (!token && gw.requireAuth !== false && (gw.tokenFile || gw.tokenEnv)) {
        errors.push(`${gw.name || gw.url}: missing token`)
        continue
      }
      const headers = { 'Content-Type': 'application/json', ...(gw.headers || {}) }
      if (token) headers.Authorization = `Bearer ${token}`
      const body = {
        model: gw.model,
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: user },
        ],
        max_tokens: maxTokens,
        temperature,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }
      try {
        const res = await fetchImpl(gw.url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(reqTimeoutMs || gw.timeoutMs || timeoutMs),
        })
        const raw = await res.text()
        if (!res.ok) {
          errors.push(`${gw.name || gw.url}: HTTP ${res.status}`)
          continue
        }
        const parsed = JSON.parse(raw)
        const text = parsed?.choices?.[0]?.message?.content?.trim() || ''
        if (!text) {
          errors.push(`${gw.name || gw.url}: empty reply`)
          continue
        }
        return { text, gateway: gw.name || gw.url, model: gw.model }
      } catch (err) {
        errors.push(`${gw.name || gw.url}: ${err.message}`)
      }
    }
    throw new Error(`All gateways failed (${errors.join('; ') || 'none configured'})`)
  }

  async function summarizeForInbox({ title, text, kind = 'chat' }) {
    const clipped = String(text || '').trim().slice(0, 6000)
    const fallback = {
      needsYou: /\?\s*$/.test(clipped) || /^BLOCKED:/im.test(clipped),
      headline: (title || 'Chat update').slice(0, 80),
      summary: clipped.split('\n').filter(Boolean).slice(0, 2).join(' ').slice(0, 240),
      question: null,
      gateway: 'fallback',
    }
    if (!clipped || !gateways.length) return fallback
    const system = `You edit mobile inbox cards for a busy developer. Return ONLY valid JSON with keys:
- "needsYou": boolean — true ONLY if the agent is genuinely blocked, requires a concrete decision/approval before proceeding, or asks the user to take a real-world action (e.g., check hardware, pay a bill, confirm a purchase). Set false if the task is already complete and the agent merely ends with a polite optional offer like "Let me know if you want X" or "Want me to also do Y?".
- "headline": string (4-8 plain words, outcome-led, no jargon)
- "summary": string (max 2 crisp sentences, <=180 chars total, no file paths, commit hashes, or filler)
- "question": string or null (the exact concrete decision asked of the user when needsYou is true, else null)`
    const user = `Source kind: ${kind}\nChat title: ${title || 'Untitled'}\nLatest message:\n${clipped}`
    try {
      const res = await complete({ system, user, maxTokens: 220, temperature: 0.1, json: true })
      const cleaned = res.text.replace(/^```(?:json)?\s*|\s*```$/g, '')
      const obj = JSON.parse(cleaned)
      return {
        needsYou: Boolean(obj.needsYou),
        headline: typeof obj.headline === 'string' && obj.headline.trim() ? obj.headline.trim().slice(0, 100) : fallback.headline,
        summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim().slice(0, 320) : fallback.summary,
        question: typeof obj.question === 'string' && obj.question.trim() ? obj.question.trim().slice(0, 200) : null,
        gateway: res.gateway,
      }
    } catch {
      return fallback
    }
  }

  return { complete, summarizeForInbox, listGateways: () => gateways.map(g => ({ name: g.name, url: g.url, model: g.model })) }
}
