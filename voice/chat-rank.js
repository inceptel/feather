// How likely he means a chat: what matched, plus how recently it was used.
// He mostly talks to chats from the last few minutes or hours, so recency earns up to about +17:
// 5 minutes ago ≈ +17, 1 hour ≈ +15, 1 day ≈ +9, 2 days ≈ +6.5, 3 days ≈ +4.5, 7 days ≈ +1.
// A title word is worth 10 and a content-only hit 1. So a chat from a few minutes ago that only
// mentions the word beats a chat named for it from 3+ days ago, but loses to one named for it
// from today or yesterday ("alexa" still finds "Alexa replacement" first).
export function recencyBonus(updatedAt, now = Date.now()) {
  const t = Date.parse(updatedAt || 0);
  if (!t) return 0;
  const hours = Math.max(0, now - t) / 3_600_000;
  return 4 * 0.5 ** hours + 13 * 0.5 ** (hours / 48);
}

// A spoken name that fits several chats still means one, when only one of them is fresh:
// used in the last 3 hours while every other match is over a day old.
export function clearlyNewest(list, now = Date.now()) {
  const age = c => now - (Date.parse(c.updatedAt || 0) || 0);
  const fresh = list.filter(c => age(c) < 3 * 3_600_000);
  return fresh.length === 1 && list.every(c => c === fresh[0] || age(c) > 24 * 3_600_000) ? fresh[0] : null;
}
