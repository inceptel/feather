import test from 'node:test'
import assert from 'node:assert/strict'
import { creditsSpent, periodRanges } from '../server/core/usage.js'
import { estimateUsd, providerOf } from '../server/core/usage-pricing.js'
import { normalizeAnthropicLimits, normalizeAnthropicUsage } from '../server/core/provider-limits.js'
import { allAdapters } from '../server/harnesses/index.js'

const iso = ms => new Date(ms).toISOString()

test('periods follow the reader’s calendar, including a daylight-saving month and a Monday week', () => {
  // Friday 18 December 2026, 02:19 Eastern. The server clock is irrelevant.
  const now = Date.parse('2026-12-18T07:19:00Z')
  const p = Object.fromEntries(periodRanges(now, 'America/New_York').map(r => [r.key, r]))
  assert.equal(iso(p.today.start), '2026-12-18T05:00:00.000Z')
  assert.deepEqual([iso(p.yesterday.start), iso(p.yesterday.end)], ['2026-12-17T05:00:00.000Z', '2026-12-18T05:00:00.000Z'])
  assert.equal(iso(p.week.start), '2026-12-14T05:00:00.000Z')
  assert.deepEqual([iso(p.lastWeek.start), iso(p.lastWeek.end)], ['2026-12-07T05:00:00.000Z', '2026-12-14T05:00:00.000Z'])
  // November began in daylight time, so its first midnight is 04:00 UTC and December's is 05:00.
  assert.deepEqual([iso(p.lastMonth.start), iso(p.lastMonth.end)], ['2026-11-01T04:00:00.000Z', '2026-12-01T05:00:00.000Z'])
  assert.equal(iso(p['7d'].start), '2026-12-12T05:00:00.000Z')
  // In January, last month is December of the year before.
  const jan = Object.fromEntries(periodRanges(Date.parse('2027-01-03T12:00:00Z'), 'America/New_York').map(r => [r.key, r]))
  assert.equal(iso(jan.lastMonth.start), '2026-12-01T05:00:00.000Z')
})

test('credit use counts balance drops and ignores a top-up', () => {
  const samples = [[10, 500], [20, 450], [30, 5450], [40, 5400], [50, 5390]]
  assert.equal(creditsSpent(samples, 0, 100), 110)
  // A drop belongs to the span in which the lower balance was seen.
  assert.equal(creditsSpent(samples, 35, 45), 50)
  assert.equal(creditsSpent([], 0, 100), 0)
})

test('requests are valued at the model’s own list price and grouped by the company behind the model', () => {
  const ev = (model, extra = {}) => ({ model, harness: 'omp', input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 0, cost: null, ...extra })
  assert.equal(estimateUsd(ev('claude-fable-5-2')), 48.2)
  assert.equal(estimateUsd(ev('claude-opus-5-5')), 24.2)
  // Above 272k prompt tokens OpenAI bills the whole request at its long-context rate.
  assert.equal(estimateUsd(ev('gpt-6.3-astra')), 16 + 60 + 0.8)
  assert.equal(estimateUsd(ev('gpt-6.3-astra', { input: 1000, output: 1000, cacheRead: 0 })), 0.048)
  assert.equal(estimateUsd(ev('gpt-6.2-sol', { input: 1000, output: 1000, cacheRead: 0 })), 0.012)
  assert.equal(estimateUsd(ev('mystery-model')), null)
  assert.equal(estimateUsd(ev('mystery-model', { cost: 1.5 })), 1.5)
  assert.deepEqual(['claude-fable-5-2', 'gpt-6-astra', 'gemini-4-neon-xhigh', 'mystery'].map(model => providerOf({ model, harness: 'omp' })),
    ['claude', 'openai', 'gemini', 'other'])
  assert.equal(providerOf({ model: 'codex', harness: 'codex' }), 'openai')
})

test('Antigravity token counts written on the record itself are counted', () => {
  const agy = allAdapters().find(a => a.id === 'agy')
  const line = JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-15T13:51:00Z', model: 'gemini-4-neon-xhigh',
    input_tokens: 6512, cache_read_tokens: 154980, output_tokens: 697 })
  const [event] = agy.parseUsage(line, 'chat')
  assert.deepEqual([event.input, event.cacheRead, event.output], [6512, 154980, 697])
})

test('the plan’s per-model weekly limit is read, and an unset extra-usage meter is not shown as 0% used', () => {
  const doc = {
    five_hour: null,
    seven_day: { utilization: 22, resets_at: '2026-12-19T11:00:00+00:00' },
    extra_usage: { is_enabled: false, utilization: null },
    limits: [
      { kind: 'weekly_all', group: 'weekly', percent: 22, percent_precise: 21.3, resets_at: '2026-12-19T11:00:00+00:00', scope: null, is_active: false },
      { kind: 'weekly_scoped', group: 'weekly', percent: 32, resets_at: '2026-12-19T11:00:00+00:00', scope: { model: { display_name: 'Fable' } }, is_active: true },
    ],
  }
  assert.deepEqual(normalizeAnthropicUsage(doc).map(w => w.name), ['seven_day'])
  assert.deepEqual(normalizeAnthropicLimits(doc), [
    { kind: 'weekly_all', group: 'weekly', model: null, usedPercent: 21.3, resetsAt: '2026-12-19T11:00:00.000Z', active: false },
    { kind: 'weekly_scoped', group: 'weekly', model: 'Fable', usedPercent: 32, resetsAt: '2026-12-19T11:00:00.000Z', active: true },
  ])
  assert.deepEqual(normalizeAnthropicLimits({}), [])
})
