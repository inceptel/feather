// List prices in USD per 1M tokens, used to value subscription usage that has
// no bill of its own. Sources, read 2026-12-18:
//   Claude  https://platform.claude.com/docs/en/about-claude/pricing
//   OpenAI  https://developers.openai.com/api/docs/pricing (Standard tier)
//   Gemini  third-party listings only; Google's own page was not readable.
// Bump PRICING_VERSION whenever a rate changes so cached totals are rebuilt.
export const PRICING_VERSION = 2

// First match wins, so specific versions go before family fallbacks.
// `long` applies to the whole request once its prompt exceeds `longOver` tokens.
const RATES = [
  { match: /(fable|mythos)-5-2/i, in: 8, out: 40, cacheRead: 0.2, cacheWrite: 10 },
  { match: /fable|mythos/i, in: 10, out: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  { match: /opus-5-5/i, in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  { match: /opus-4-1|opus-4(?!-\d)/i, in: 15, out: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  { match: /opus/i, in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  { match: /sonnet-5-5/i, in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  { match: /sonnet-5/i, in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  { match: /sonnet/i, in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { match: /haiku-5-5/i, in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125,
    longOver: 100_000, long: { in: 0.5, out: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
  { match: /haiku/i, in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 },

  { match: /gpt-6\.[23]-astra/i, in: 8, out: 40, cacheRead: 0.4, longOver: 272_000, long: { in: 16, out: 60, cacheRead: 0.8 } },
  { match: /gpt-6(\.\d)?-astra/i, in: 10, out: 50, cacheRead: 1, longOver: 272_000, long: { in: 20, out: 75, cacheRead: 2 } },
  { match: /gpt-6\.[12]-sol/i, in: 2, out: 10, cacheRead: 0.1, longOver: 272_000, long: { in: 4, out: 15, cacheRead: 0.2 } },
  { match: /gpt-6(\.\d)?-sol/i, in: 2, out: 10, cacheRead: 0.2, longOver: 272_000, long: { in: 4, out: 15, cacheRead: 0.4 } },
  { match: /gpt-6(\.\d)?-terra/i, in: 1, out: 5, cacheRead: 0.05, longOver: 272_000, long: { in: 2, out: 7.5, cacheRead: 0.1 } },
  { match: /gpt-6(\.\d)?-luna/i, in: 0.1, out: 0.5, cacheRead: 0.01, longOver: 272_000, long: { in: 0.2, out: 0.75, cacheRead: 0.02 } },
  { match: /gpt-5\.6-sol/i, in: 5, out: 30, cacheRead: 0.5, longOver: 272_000, long: { in: 10, out: 45, cacheRead: 1 } },
  { match: /gpt-5\.6-terra/i, in: 2, out: 12, cacheRead: 0.2, longOver: 272_000, long: { in: 4, out: 18, cacheRead: 0.4 } },
  { match: /gpt-5\.6-luna/i, in: 0.2, out: 1.2, cacheRead: 0.02, longOver: 272_000, long: { in: 0.4, out: 1.8, cacheRead: 0.04 } },
  { match: /gpt|codex|astra|sol|terra|luna/i, in: 2.5, out: 10, cacheRead: 0.625, rough: true },

  { match: /gemini-4-neon/i, in: 3, out: 15, cacheRead: 0.15, rough: true },
  { match: /gemini|antigravity/i, in: 1.25, out: 10, cacheRead: 0.3, rough: true },
]

export function rateFor(model) {
  return RATES.find(r => r.match.test(model || '')) || null
}

export function estimateUsd(ev) {
  if (ev.cost !== null && ev.cost !== undefined && Number.isFinite(ev.cost)) return ev.cost
  const base = rateFor(ev.model)
  if (!base) return null
  const prompt = ev.input + ev.cacheRead + ev.cacheWrite
  const rate = base.long && prompt > base.longOver ? base.long : base
  return ((ev.input * rate.in) + (ev.output * rate.out) + (ev.cacheRead * rate.cacheRead) + (ev.cacheWrite * (rate.cacheWrite || 0))) / 1e6
}

// The company whose model did the work, whichever harness carried the request.
export function providerOf(ev) {
  const model = String(ev.model || '')
  if (/claude|opus|sonnet|haiku|fable|mythos/i.test(model)) return 'claude'
  if (/gemini|antigravity/i.test(model)) return 'gemini'
  if (/gpt|codex|astra|terra|luna|\bsol\b|^o\d/i.test(model)) return 'openai'
  if (ev.harness === 'claude') return 'claude'
  if (ev.harness === 'codex') return 'openai'
  if (ev.harness === 'agy') return 'gemini'
  return 'other'
}
