export type Reply = { callId: string; index: number; question: string; answer: string }
const tag = 'send_user_message_question_reply'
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
