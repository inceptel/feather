import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeChatPage } from '../frontend/src/lib/delivery.ts'
import type { ChatMessage } from '../frontend/src/api.ts'

// A fixture row and its independently constructed expected copy share one clock tick.
const timestamp = new Date().toISOString()
function row(uuid: string, role: ChatMessage['role'] = 'assistant', text = uuid): ChatMessage {
  return { uuid, role, content: [{ type: 'text', text }], timestamp }
}
const delivered = (items: ChatMessage[]) => items.map(m => [m.uuid, m.role, m.delivery || ''])

test('refresh keeps older pages, handles same-ID call and result, and removes overlapping live rows', () => {
  const prev = [row('older'), row('pair'), row('pair', 'user'), row('live')]
  const view = mergeChatPage(prev, [row('pair', 'user'), row('live')], true, [row('live'), row('later')])
  assert.ok(view.keptOlder)
  assert.deepEqual(delivered(view.messages), [
    ['older', 'assistant', ''], ['pair', 'assistant', ''], ['pair', 'user', 'delivered'],
    ['live', 'assistant', ''], ['later', 'assistant', ''],
  ])
})

test('a refresh never bridges a missing range or a reset with old messages', () => {
  const prev = [row('a'), row('b')]
  assert.deepEqual(mergeChatPage(prev, [row('z')], true, []), { messages: [row('z')], keptOlder: false })
  assert.deepEqual(mergeChatPage(prev, [row('b')], false, []), { messages: [row('b')], keptOlder: false })
})

test('a pending send survives delayed history until the transcript or stream acknowledges it exactly once', () => {
  const pending: ChatMessage = { ...row('opt-1', 'user', 'hello'), delivery: 'sent' }
  const prev = [row('older'), pending]
  const landed = row('real', 'user', 'hello')
  const waiting = mergeChatPage(prev, [row('older')], false, [])
  assert.equal(waiting.messages.at(-1)?.delivery, 'sent')
  for (const [page, live] of [[[row('older'), landed], []], [[row('older')], [landed]]]) {
    const merged = mergeChatPage(prev, page, false, live)
    assert.deepEqual(delivered(merged.messages), [['older', 'assistant', ''], ['real', 'user', 'delivered']])
  }
})
