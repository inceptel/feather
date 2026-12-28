import path from 'node:path'
import { makeUsageReader } from './usage-reader.js'
import { createProviderLimits } from './provider-limits.js'
import { estimateUsd } from './usage-pricing.js'

const WINDOWS = [
  { key: '5h', label: '5 hours', ms: 5 * 3_600_000 },
  { key: '24h', label: '24 hours', ms: 24 * 3_600_000 },
  { key: '7d', label: '7 days', ms: 7 * 86_400_000 },
]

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

const PROVIDERS = ['claude', 'openai', 'gemini', 'other']

function addBucket(t, b) {
  t.requests += b.requests
  t.input += b.input; t.output += b.output; t.cacheRead += b.cacheRead; t.cacheWrite += b.cacheWrite
  t.cost += b.cost
  return t
}

function groupBuckets(list, keyOf, metaOf) {
  const map = new Map()
  for (const b of list) {
    const k = keyOf(b)
    let row = map.get(k)
    if (!row) { row = { ...metaOf(b), ...emptyTotals() }; map.set(k, row) }
    addBucket(row, b)
  }
  return [...map.values()].sort((x, y) => y.cost - x.cost || (y.input + y.output + y.cacheRead) - (x.input + x.output + x.cacheRead))
}

export function validZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz } catch { return null }
}

function zoned(ms, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(ms).map(p => [p.type, p.value]))
  return { y: +parts.year, m: +parts.month, d: +parts.day, h: +parts.hour, min: +parts.minute,
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) }
}

// UTC instant of local midnight on a calendar day (month and day may overflow).
function midnight(tz, y, m, d) {
  const wall = Date.UTC(y, m - 1, d)
  let at = wall
  for (let i = 0; i < 3; i++) {
    const z = zoned(at, tz)
    at -= Date.UTC(z.y, z.m - 1, z.d, z.h, z.min) - wall
  }
  return at
}

// Calendar periods in the reader's time zone. Weeks start on Monday.
export function periodRanges(now, tz) {
  const { y, m, d, weekday } = zoned(now, tz)
  const day = offset => midnight(tz, y, m, d + offset)
  return [
    { key: 'today', label: 'Today', start: day(0), end: now },
    { key: 'yesterday', label: 'Yesterday', start: day(-1), end: day(0) },
    { key: 'week', label: 'This week', start: day(-weekday), end: now },
    { key: 'lastWeek', label: 'Last week', start: day(-weekday - 7), end: day(-weekday) },
    { key: '7d', label: 'Last 7 days', start: day(-6), end: now },
    { key: 'month', label: 'This month', start: midnight(tz, y, m, 1), end: now },
    { key: 'lastMonth', label: 'Last month', start: midnight(tz, y, m - 1, 1), end: midnight(tz, y, m, 1) },
    { key: '30d', label: 'Last 30 days', start: day(-29), end: now },
  ]
}

// Credits drawn in a span: the sum of balance drops, so a top-up is not counted as negative use.
export function creditsSpent(samples, start, end) {
  let spent = 0, prev = null
  for (const [at, balance] of samples) {
    if (at > end) break
    if (prev !== null && at >= start && balance < prev) spent += prev - balance
    prev = balance
  }
  return spent
}

export function createUsageService({ config, chatsState, fetchImpl = globalThis.fetch, env = process.env }) {
  const scanLedger = makeUsageReader(config, chatsState)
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

  async function snapshot(force = false, zone = null) {
    const ledger = await scanLedger()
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
    const tz = validZone(zone) || validZone(env.FEATHER_TZ) || Intl.DateTimeFormat().resolvedOptions().timeZone
    const title = b => meta[b.sessionId]?.title || b.sessionId?.slice(0, 8) || 'unknown'
    const periods = periodRanges(now, tz).map(p => {
      const first = Math.floor(p.start / 3_600_000), last = Math.floor((p.end - 1) / 3_600_000)
      const list = ledger.buckets.filter(b => b.hour >= first && b.hour <= last)
      const byProvider = Object.fromEntries(PROVIDERS.map(name => [name, emptyTotals()]))
      for (const b of list) addBucket(byProvider[b.provider] || byProvider.other, b)
      return {
        ...p,
        start: new Date(p.start).toISOString(),
        end: new Date(p.end).toISOString(),
        totals: list.reduce(addBucket, emptyTotals()),
        unpriced: list.reduce((n, b) => n + b.unpriced, 0),
        byProvider,
        codexCredits: creditsSpent(ledger.credits, p.start, p.end),
        byModel: groupBuckets(list, b => `${b.harness}|${b.model}`, b => ({ harness: b.harness, provider: b.provider, model: b.model })),
        bySession: groupBuckets(list, b => `${b.harness}|${b.sessionId}`, b => ({ harness: b.harness, sessionId: b.sessionId, title: title(b) })).slice(0, 15),
      }
    })
    const days = []
    const today = zoned(now, tz)
    for (let i = 29; i >= 0; i--) {
      const start = midnight(tz, today.y, today.m, today.d - i), end = midnight(tz, today.y, today.m, today.d - i + 1)
      const first = Math.floor(start / 3_600_000), last = Math.floor((end - 1) / 3_600_000)
      const row = { start: new Date(start).toISOString(), claude: 0, openai: 0, gemini: 0, other: 0 }
      for (const b of ledger.buckets) if (b.hour >= first && b.hour <= last) row[PROVIDERS.includes(b.provider) ? b.provider : 'other'] += b.cost
      days.push(row)
    }
    return { generatedAt: new Date(now).toISOString(), tz, files: ledger.files, incomplete: ledger.incomplete, providers, windows, periods, days }
  }

  return { snapshot, anthropicLimits: providerLimits.anthropicLimits }
}
