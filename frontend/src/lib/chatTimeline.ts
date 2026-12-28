import { readNote, type ContextNote } from '../replies/format.ts'
import type { ChatMessage, ContentBlock } from '../api'
import { displayReplies, parseReplies, type Reply } from './questionReplies.ts'

export type CodexQuestion = { title: string; options?: string[] | null }

type MessageItem = { kind: 'message'; key: string; msg: ChatMessage; questions?: CodexQuestion[]; replies?: Reply[]; note?: ContextNote }
export type TimelineItem = MessageItem | { kind: 'activity'; key: string; messages: ChatMessage[] }

const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

function isQuestion(value: unknown): value is CodexQuestion {
  if (!value || typeof value !== 'object' || !('title' in value) || !hasText(value.title)) return false
  return !('options' in value) || value.options == null || (Array.isArray(value.options) && value.options.every(hasText))
}

// Codex records each of these user-facing events as one tool call. Project only
// the view, so a mid-turn reply never looks like a turn end to the chat stream.
function codexNotice(msg: ChatMessage, results: Map<string, ContentBlock>): MessageItem | null {
  if (msg.role !== 'assistant' || msg.content?.length !== 1) return null
  const [block] = msg.content
  if (block.type !== 'tool_use' || (block.id && results.get(block.id)?.is_error)) return null
  const { name, input } = block
  let text: string
  let questions: CodexQuestion[] | undefined
  if (name === 'send_message_to_user_async' && hasText(input?.message)) {
    text = input.message
  } else if (name === 'request_user_input_async') {
    const list = input?.questions
    if (!Array.isArray(list) || !list.length || !list.every(isQuestion)) return null
    questions = list
    text = list.map(q => [q.title, ...(q.options || []).map(o => '• ' + o)].join('\n')).join('\n\n')
  } else return null
  return { kind: 'message', key: msg.uuid, msg: { ...msg, content: [{ type: 'text', text }] }, questions }
}

export function chatTimeline(messages: ChatMessage[], agent: string | undefined | TimelineItem[], results: Map<string, ContentBlock> = new Map(), previous: TimelineItem[] = []): TimelineItem[] {
  if (Array.isArray(agent)) { previous = agent; agent = undefined }
  const items: TimelineItem[] = []
  for (const msg of messages) {
    const blocks = msg.content || []
    const text = blocks.some(b => b.type === 'text' && b.text?.trim())
    const trace = blocks.some(b => (b.type === 'thinking' && b.thinking?.trim()) || b.type === 'tool_use')
    if (!text && !trace) continue
    if (msg.role === 'user' && text) {
      const last = blocks.filter(b => b.type === 'text' && b.text).at(-1)
      const {note, text: body} = readNote(last?.text || '')
      if (note) {
        const content = blocks.map(b => b === last ? {...b,text:body} : b)
        items.push({kind:'message', key:msg.uuid, msg:{...msg,content}, note})
        continue
      }
    }
    if (agent === 'codex' && msg.role === 'user' && blocks.length === 1 && blocks[0].type === 'text') {
      const replies = parseReplies(blocks[0].text || '')
      if (replies) {
        const content: ContentBlock[] = [{ type: 'text', text: displayReplies(replies) }]
        items.push({ kind: 'message', key: msg.uuid, msg: { ...msg, content }, replies })
        continue
      }
    }
    const notice = agent === 'codex' && !text && codexNotice(msg, results)
    if (notice) items.push(notice)
    else if (msg.role === 'assistant' && !text) {
      const last = items.at(-1)
      if (last?.kind === 'activity') last.messages.push(msg)
      else items.push({ kind: 'activity', key: `act:${msg.uuid}`, messages: [msg] })
    } else items.push({ kind: 'message', key: msg.uuid, msg })
  }
  return previous.length ? keepUnchanged(previous, items) : items
}

// Solid's <For> keys rows by object identity. Recreating the transcript on
// every event loses text selection, image state and the reader's position.
function keepUnchanged(previous: TimelineItem[], items: TimelineItem[]) {
  const identity = (item: TimelineItem) => (item.kind === 'message' ? item.msg.role : 'activity') + ':' + item.key
  const byKey = new Map(previous.map(item => [identity(item), item]))
  function same(a: ChatMessage, b: ChatMessage) {
    return a === b || (a.uuid === b.uuid && a.timestamp === b.timestamp && a.role === b.role &&
      a.delivery === b.delivery && a.phase === b.phase && a.afterUuid === b.afterUuid && a.turnEnd === b.turnEnd &&
      (a.content === b.content || JSON.stringify(a.content) === JSON.stringify(b.content)))
  }
  return items.map(item => {
    const old = byKey.get(identity(item))
    if (old?.kind === 'message' && item.kind === 'message' && same(old.msg, item.msg) &&
        (old.note === item.note || JSON.stringify(old.note) === JSON.stringify(item.note)) &&
        (old.questions === item.questions || JSON.stringify(old.questions) === JSON.stringify(item.questions)) &&
        (old.replies === item.replies || JSON.stringify(old.replies) === JSON.stringify(item.replies))) return old
    if (old?.kind === 'activity' && item.kind === 'activity') {
      const byId = new Map(old.messages.map(step => [step.uuid, step]))
      item.messages = item.messages.map(m => {
        const step = byId.get(m.uuid)
        return step && same(step,m) ? step : m
      })
      if (item.messages.length === old.messages.length && item.messages.every((m, i) => m === old.messages[i])) return old
    }
    return item
  })
}
