/** Labels written by an AI or the server can carry emoji. The interface shows its own icons instead. */
export function plainLabel(text: string): string {
  return (text || '').replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\u20E3\uFE0F\u200D]/gu, '')
    .replace(/[✓✔✕✖↗→←↑↓⚡⏰☰]/gu, '').replace(/\s{2,}/g, ' ').trim()
}

const TOPICS: Array<[RegExp, string]> = [
  [/ship|deliver|order|shop|buy|cart|store/i, 'cart'], [/bill|receipt|invoice|pay|bank|financ|money|tax/i, 'receipt'],
  [/travel|trip|flight|hotel/i, 'travel'], [/calendar|meeting|event|schedul/i, 'calendar'], [/news|digest|read/i, 'brief'],
  [/promo|market|noise|spam|newsletter/i, 'news'], [/alert|urgent|security|fail/i, 'alert'], [/home|house|family|hoa/i, 'home'],
  [/health|medical|doctor/i, 'heart'], [/school|class|people|social|friend/i, 'people'], [/code|dev|build|deploy|repo|github/i, 'code'],
  [/mail/i, 'mail'], [/agent|chat|bot/i, 'agent'], [/work|project|client|business/i, 'work'], [/video|film|media|music/i, 'watch'],
]
/** A topic tab arrives with a name chosen by AI. Pick the closest icon from the set. */
export const topicIcon = (label: string) => TOPICS.find(([re]) => re.test(label))?.[1] || 'tag'
