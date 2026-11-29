import fs from 'node:fs'
import path from 'node:path'
import { allAdapters } from '../harnesses/index.js'
import { readKeyvaultKey } from '../config.js'

const WINDOWS = [
  { key: '5h', label: '5 hours', ms: 5 * 3_600_000 },
  { key: '24h', label: '24 hours', ms: 24 * 3_600_000 },
  { key: '7d', label: '7 days', ms: 7 * 86_400_000 },
]

// Rough list-price USD per 1M tokens when harness doesn't provide cost.
const LIST_RATES = [
  { match: /opus/i, in: 15, out: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  { match: /sonnet|fable/i, in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: /haiku/i, in: 0.8, out: 4, cacheRead: 0.08, cacheWrite: 1 },
  { match: /gpt|codex|luna|sol/i, in: 2.5, out: 10, cacheRead: 0.625, cacheWrite: 0 },
  { match: /gemini|antigravity/i, in: 1.25, out: 10, cacheRead: 0.3, cacheWrite: 0 },
]

function estimateUsd(ev) {
  if (ev.cost !== null && Number.isFinite(ev.cost)) return ev.cost
  const rate = LIST_RATES.find(r => r.match.test(ev.model || ''))
  if (!rate) return null
  return ((ev.input * rate.in) + (ev.output * rate.out) + (ev.cacheRead * rate.cacheRead) + (ev.cacheWrite * rate.cacheWrite)) / 1e6
}

function emptyTotals() {
  return { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }
}

function addTotals(t, ev) {
  t.requests++
  t.input += ev.input
  t.output += ev.output
  t.cacheRead += ev.cacheRead
  t.cacheWrite += ev.cacheWrite
  const est = estimateUsd(ev)
  if (est !== null) t.cost += est
  return t
}

function groupBy(events, keyOf, metaOf) {
  const map = new Map()
  for (const ev of events) {
    const k = keyOf(ev)
    let row = map.get(k)
    if (!row) { row = { ...metaOf(ev), ...emptyTotals(), lastAt: 0 }; map.set(k, row) }
    addTotals(row, ev)
    if (ev.at > row.lastAt) row.lastAt = ev.at
  }
  return [...map.values()].sort((a, b) => (b.input + b.output + b.cacheRead) - (a.input + a.output + a.cacheRead))
}

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }

export function createUsageService({ config, chatsState, fetchImpl = globalThis.fetch }) {
  const fileCache = new Map() // fpath -> { size, mtimeMs, events, rateLimits }
  const providerCache = { fetchedAt: 0, data: null }
  const retentionMs = 8 * 86_400_000

  function scanLedger() {
    const now = Date.now()
    const cutoff = now - retentionMs
    const meta = chatsState.read()
    const events = []
    let codexRateLimits = null
    let files = 0
    const seen = new Set()

    for (const adapter of allAdapters()) {
      for (const c of adapter.discoverOnDisk(meta, config)) {
        if (c.mtimeMs < cutoff) continue
        seen.add(c.fpath)
        files++
        let rec = fileCache.get(c.fpath)
        if (!rec || rec.size !== c.size || rec.mtimeMs !== c.mtimeMs) {
          try {
            const text = fs.readFileSync(c.fpath, 'utf8')
            const parsed = adapter.parseUsage(text, c.id)
            rec = Array.isArray(parsed)
              ? { size: c.size, mtimeMs: c.mtimeMs, events: parsed, rateLimits: null }
              : { size: c.size, mtimeMs: c.mtimeMs, events: parsed.events || [], rateLimits: parsed.rateLimits || null }
            fileCache.set(c.fpath, rec)
          } catch { continue }
        }
        for (const ev of rec.events) if (ev.at >= cutoff) events.push(ev)
        if (rec.rateLimits && (!codexRateLimits || rec.rateLimits.at > codexRateLimits.at)) codexRateLimits = rec.rateLimits
      }
    }
    for (const k of fileCache.keys()) if (!seen.has(k)) fileCache.delete(k)
    return { events, codexRateLimits, files, scannedAt: now }
  }

  async function fetchProviders(codexRateLimits, force = false) {
    const now = Date.now()
    if (!force && providerCache.data && now - providerCache.fetchedAt < 5 * 60_000) return providerCache.data
    const out = { anthropic: { windows: [], error: null }, codex: { windows: [], error: null }, openrouter: { error: null } }

    // OpenRouter credits
    const orKey = readKeyvaultKey('OPENROUTER_API_KEY', config.home)
    if (orKey) {
      try {
        const res = await fetchImpl('https://openrouter.ai/api/v1/credits', { headers: { Authorization: `Bearer ${orKey}` }, signal: AbortSignal.timeout(8000) })
        if (res.ok) {
          const d = (await res.json())?.data || {}
          out.openrouter = { totalCredits: Number(d.total_credits) || 0, totalUsage: Number(d.total_usage) || 0, remaining: (Number(d.total_credits) || 0) - (Number(d.total_usage) || 0), error: null }
        } else out.openrouter.error = `HTTP ${res.status}`
      } catch (e) { out.openrouter.error = e.message }
    } else out.openrouter.error = 'No OpenRouter key'

    // OMP auth broker / Anthropic OAuth
    const anthropicAuth = readJson(path.join(config.home, '.omp/agent/auth.json'))?.anthropic?.access
      || readJson(path.join(config.home, '.claude/.credentials.json'))?.claudeAiOauth?.accessToken
    if (anthropicAuth) {
      try {
        const res = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {
          headers: { Authorization: `Bearer ${anthropicAuth}`, 'anthropic-beta': 'oauth-2025-04-20' },
          signal: AbortSignal.timeout(8000),
        })
        if (res.ok) {
          const doc = await res.json()
          out.anthropic.windows = Object.entries(doc || {})
            .filter(([, v]) => v && Number.isFinite(Number(v.utilization)))
            .map(([name, v]) => ({ name, utilization: Number(v.utilization), resetsAt: v.resets_at || null }))
        } else out.anthropic.error = res.status === 429 ? 'Rate-limited by Anthropic usage API' : `HTTP ${res.status}`
      } catch (e) { out.anthropic.error = e.message }
    }

    // Codex limits from rollout transcripts
    if (codexRateLimits) {
      for (const key of ['primary', 'secondary']) {
        const v = codexRateLimits[key]
        if (!v || !Number.isFinite(Number(v.used_percent))) continue
        const mins = Number(v.window_minutes)
        out.codex.windows.push({
          name: Number.isFinite(mins) ? (mins >= 1440 ? `${Math.round(mins / 1440)}d` : `${Math.round(mins / 60)}h`) : key,
          utilization: Number(v.used_percent) / 100,
          resetsAt: Number.isFinite(Number(v.resets_at)) ? new Date(Number(v.resets_at) * 1000).toISOString() : null,
        })
      }
    }

    providerCache.fetchedAt = now
    providerCache.data = out
    return out
  }

  async function snapshot(force = false) {
    const ledger = scanLedger()
    const providers = await fetchProviders(ledger.codexRateLimits, force)
    const now = Date.now()
    const meta = chatsState.read()
    const windows = WINDOWS.map(w => {
      const since = now - w.ms
      const list = ledger.events.filter(e => e.at >= since && e.at <= now + 60_000)
      const totals = list.reduce(addTotals, emptyTotals())
      return {
        key: w.key,
        label: w.label,
        totals,
        byModel: groupBy(list, e => `${e.harness}|${e.model}`, e => ({ harness: e.harness, model: e.model })),
        bySession: groupBy(list, e => `${e.harness}|${e.sessionId}`, e => ({
          harness: e.harness,
          sessionId: e.sessionId,
          title: meta[e.sessionId]?.title || e.sessionId?.slice(0, 8) || 'unknown',
          model: e.model,
        })).slice(0, 15),
      }
    })
    return { generatedAt: new Date(now).toISOString(), files: ledger.files, providers, windows }
  }

  return { snapshot }
}
