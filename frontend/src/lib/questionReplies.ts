import type { CodexQuestion, TimelineItem } from './chatTimeline.ts'
import { agentNotice } from './agentNotice.ts'

export type Answer = { choice: string; text: string }
export type QuestionState = 'open' | 'earlier' | 'sent' | 'answered'
export type AnswerSender = (sessionId: string, text: string, messageId: string) => Promise<void>

export type Reply = { callId: string; index: number; question: string; answer: string }
const tag = 'send_user_message_question_reply'

export const questionId = (key: string) => 'question-' + key.replace(/[^a-zA-Z0-9._~-]/g,
  c => '%' + c.charCodeAt(0).toString(16).padStart(4, '0'))

export function restoreAnswers(questions: CodexQuestion[], raw: string): Answer[] {
  let saved: unknown
  try { saved = raw && JSON.parse(raw) } catch { saved = null }
  return questions.map((q, i) => {
    const a = Array.isArray(saved) && saved[i]
    return {
      choice: typeof a?.choice === 'string' && q.options?.includes(a.choice) ? a.choice : '',
      text: typeof a?.text === 'string' ? a.text : '',
    }
  })
}

export function answerText(answer: Answer) {
  return [answer.choice, answer.text.trim()].filter(Boolean).join('\n\n')
}

function quoteTitle(title: string) {
  const clean = title.replace(/[\u0000-\u0020\u007f]+/g, ' ').trim()
  const label = clean.length > 200 ? clean.slice(0, 85) + ' … ' + clean.slice(-110) : clean
  return label.replace(/[\\[\]<>*_`~$]/g, '\\$&')
}

// Use the same envelope as Codex's own queued-question picker. Match by
// call and question index, even if the same title appears in several cards.
export function composeReply(key: string, questions: CodexQuestion[], answers: Answer[], indices = questions.map((_, i) => i)) {
  if (!indices.length || questions.length !== answers.length || indices.some(i => !answers[i] || !answerText(answers[i]))) return ''
  const rows = indices.map(i => ({
    answer: answerText(answers[i]), question: questions[i].title,
    questionItemId: JSON.stringify(['request_user_input_async', key, i]),
  }))
  const json = JSON.stringify(rows).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  return '<' + tag + '>\n' + json + '\n</' + tag + '>'
}

export function parseReplies(text: string): Reply[] | undefined {
  const opening = '<' + tag + '>', closing = '</' + tag + '>'
  if (!text.includes(opening)) return
  const body = text.trim().replace(/^<pasted_content\b[^>]*>\s*|\s*<\/pasted_content\b[^>]*>$/gi, '')
  if (!body.startsWith(opening) || !body.endsWith(closing)) return
  try {
    const rows = JSON.parse(body.slice(opening.length, -closing.length))
    if (!Array.isArray(rows) || !rows.length) return
    const out: Reply[] = []
    for (const row of rows) {
      if (typeof row?.answer !== 'string' || !row.answer.trim() || typeof row.question !== 'string' ||
          !row.question.trim() || typeof row.questionItemId !== 'string') return
      const id = JSON.parse(row.questionItemId)
      if (!Array.isArray(id) || id.length !== 3 || id[0] !== 'request_user_input_async' ||
          typeof id[1] !== 'string' || !id[1] || !Number.isSafeInteger(id[2]) || id[2] < 0) return
      out.push({ callId: id[1], index: id[2], question: row.question, answer: row.answer })
    }
    return out
  } catch { return }
}

export function displayReplies(replies: Reply[]) {
  return replies.map(r => '[Reply to “' + quoteTitle(r.question) + '”](#' + questionId(r.callId) + ')\n\n' + r.answer).join('\n\n')
}

export function questionStates(items: TimelineItem[]) {
  const states = new Map<string, QuestionState[]>()
  const cards = new Map<string, CodexQuestion[]>()
  for (const item of items) {
    if (item.kind !== 'message') continue
    if (item.questions) {
      cards.set(item.key, item.questions)
      states.set(item.key, item.questions.map(() => 'open'))
      continue
    }
    const { msg } = item
    if (!states.size || msg.role !== 'user') continue
    if (item.replies) {
      for (const r of item.replies) {
        const state = states.get(r.callId)
        if (!state || cards.get(r.callId)?.[r.index]?.title !== r.question || state[r.index] === 'answered') continue
        state[r.index] = msg.delivery === 'sent' ? 'sent' : 'answered'
      }
    } else if (msg.delivery !== 'sent') {
      const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim()
      if (!text || agentNotice(text)) continue
      // A regular message may already cover several requests. Keep them
      // available in history without claiming we know which were answered.
      for (const state of states.values()) {
        for (let i = 0; i < state.length; ++i) if (state[i] === 'open') state[i] = 'earlier'
      }
    }
  }
  return states
}
