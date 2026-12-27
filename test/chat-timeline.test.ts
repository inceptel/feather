import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChatMessage } from '../frontend/src/api.ts'
import { chatTimeline } from '../frontend/src/lib/chatTimeline.ts'

function reply(uuid: string, text: string): ChatMessage {
  return { uuid, role: 'assistant', content: [{ type: 'text', text }] }
}

test('reconnect keeps unchanged rows mounted and replaces edits and delivery changes', () => {
  const prompt: ChatMessage = { ...reply('q', 'Hello'), role: 'user', delivery: 'sent' }
  const first = chatTimeline([prompt, reply('a', 'One'), reply('b', 'Two')], [])
  const next = chatTimeline([
    { ...prompt, delivery: 'delivered' }, reply('a', 'One'), reply('b', 'Edited'), reply('c', 'Three'),
  ], first)
  assert.notEqual(next[0], first[0])
  assert.equal(next[1], first[1])
  assert.notEqual(next[2], first[2])
  assert.equal(next.length, 4)
})

test('tool results stay out of the timeline and growing groups reuse their existing steps', () => {
  function step(uuid: string): ChatMessage {
    return { uuid, role: 'assistant', content: [{ type: 'tool_use', id: uuid, name: 'Read' }] }
  }
  const result: ChatMessage = { uuid: 'r', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a' }] }
  const before = chatTimeline([step('a')], [])
  const after = chatTimeline([step('a'), result, step('b'), reply('c', 'Done')], before)
  assert.equal(after.length, 2)
  const [first] = before, [group] = after
  assert.ok(first.kind === 'activity' && group.kind === 'activity')
  assert.equal(first.messages.length, 1)
  assert.equal(group.messages.length, 2)
  assert.equal(group.messages[0], first.messages[0])
})
