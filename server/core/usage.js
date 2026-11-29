import fs from 'node:fs'
import path from 'node:path'
import { allAdapters } from '../harnesses/index.js'
import { createProviderLimits } from './provider-limits.js'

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

export function createUsageService({ config, chatsState, fetchImpl = globalThis.fetch, env = process.env }) {
  const fileCache = new Map() // fpath -> { size, mtimeMs, events, rateLimits }
  const retentionMs = 8 * 86_400_000
  const providerLimits = createProviderLimits({
    ompAuthFile: path.join(config.home, '.omp/agent/auth.json'),
    claudeCredentialsFile: path.join(config.home, '.claude/.credentials.json'),
    keyvaultFile: path.join(config.home, 'keyvault.txt'),
    cacheFile: config.files.providerLimitsCache,
    brokerUrl: env.OMP_AUTH_BROKER_URL || 'http://127.0.0.1:8765',
    brokerTokenFile: env.OMP_AUTH_BROKER_TOKEN_FILE || path.join(config.home, '.omp/auth-broker.token'),
    fetchImpl,
    env,
  })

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

  async function snapshot(force = false) {
    const ledger = scanLedger()
    const providers = await providerLimits.snapshot({ codexRateLimits: ledger.codexRateLimits, force })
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
