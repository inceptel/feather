import test from 'node:test'
import assert from 'node:assert/strict'
import codex from '../server/harnesses/codex.js'
import type { ChatMessage, ContentBlock } from '../frontend/src/api.ts'
import { chatTimeline } from '../frontend/src/lib/chatTimeline.ts'
import { prependHistory, reconcileIncomingMessage } from '../frontend/src/lib/delivery.ts'
import { toolIntentTransition } from '../frontend/src/lib/toolIntentStatus.ts'

const timestamp = '2026-12-01T10:00:00Z'
const parse = (payload: object): ChatMessage => codex.parseLine(JSON.stringify({ type: 'response_item', timestamp, payload }))
const call = (id: string, name: string, input: object) =>
  parse({ type: 'function_call', call_id: id, name, arguments: JSON.stringify(input) })
const result = (id: string) =>
  parse({ type: 'function_call_output', call_id: id, output: '{"accepted":true}' })
const ask = (questions: unknown) => call('ask', 'request_user_input_async', { questions })
const message = '[Open the draft](https://example.org/draft)\n\n' + 'Long reply. '.repeat(80)
const update = call('reply', 'send_message_to_user_async', { message })
const questions = [{ title: 'Choose a format', options: ['A', 'B'] }, { title: 'Any notes?' }]
const question = ask(questions)
const receipt = result('ask')
const results = new Map<string, ContentBlock>([['ask', receipt.content[0]]])

test('Codex replies and questions split ordinary activity, retaining full text and order', () => {
  const first = call('one', 'exec', { command: 'date' })
  const second = call('two', 'exec', { command: 'pwd' })
  const raw = [first, result('one'), second, update, result('reply'), question, receipt, first]
  const before = structuredClone(raw)
  const items = chatTimeline(raw, 'codex', results)
  assert.deepEqual(items.map(i => i.kind), ['activity', 'message', 'message', 'activity'])
  const [tools, reply, prompt] = items
  assert.ok(tools.kind === 'activity' && reply.kind === 'message' && prompt.kind === 'message')
  assert.deepEqual(tools.messages, [first, second])
  assert.deepEqual(reply.msg.content, [{ type: 'text', text: message }])
  assert.equal(reply.msg.timestamp, timestamp)
  assert.deepEqual(prompt.questions, questions)
  assert.equal(prompt.msg.content[0].text, 'Choose a format\n• A\n• B\n\nAny notes?')
  assert.deepEqual(raw, before)
  assert.equal(toolIntentTransition(null, update).working, true)
  assert.equal(toolIntentTransition(toolIntentTransition(null, question), receipt).working, true)
})

test('Live events and split history retain the call beside its same-ID result exactly once', () => {
  const live = [question, receipt, question, receipt].reduce<ChatMessage[]>(
    (list, event) => reconcileIncomingMessage(list, event), [])
  assert.deepEqual(live, [question, receipt])
  assert.deepEqual(prependHistory([question, receipt], [receipt]), live)
  assert.deepEqual(chatTimeline([question], 'codex', new Map()), chatTimeline(live, 'codex', results))
})

test('Bad inputs, unrelated calls, other agents and errors retain their tool cards', () => {
  const malformed = [
    ask(null), ask([]), ask([{ title: ' ' }]), ask([{ title: 'Pick', options: [42] }]),
    call('n', 'send_message_to_user_async', { message: '  ' }),
    call('m', 'mcp__other__send_message_to_user_async', { message: 'Unrelated' }),
    call('o', 'exec', { message: 'internal' }),
  ]
  const items = chatTimeline(malformed, 'codex', new Map())
  assert.equal(items.length, 1)
  assert.ok(items[0].kind === 'activity')
  assert.deepEqual(items[0].messages, malformed)
  assert.equal(chatTimeline([update], 'claude', new Map())[0].kind, 'activity')
  const failed = new Map([['ask', { ...receipt.content[0], is_error: true }]])
  assert.equal(chatTimeline([question], 'codex', failed)[0].kind, 'activity')
})
