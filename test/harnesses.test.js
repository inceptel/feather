import { test } from 'node:test'
import assert from 'node:assert/strict'
import claude from '../server/harnesses/claude.js'
import codex from '../server/harnesses/codex.js'
import omp from '../server/harnesses/omp.js'
import agy from '../server/harnesses/agy.js'

test('claude parseLine strips command tags, preserves sidecar envelopes for UI collapse, emits turnEnd', () => {
  const user = claude.parseLine(JSON.stringify({
    type: 'user', uuid: 'u1', timestamp: '2026-11-29T00:00:00Z',
    message: { role: 'user', content: '<command-name>/foo</command-name>hello world' },
  }))
  assert.equal(user.content[0].text, 'hello world')

  const sidecar = claude.parseLine(JSON.stringify({
    type: 'user', uuid: 'u2', timestamp: '2026-11-29T00:00:01Z',
    message: { role: 'user', content: '[feather-sidecar g1 1 peer] "hi"' },
  }))
  assert.equal(sidecar.role, 'user')
  assert.match(sidecar.content[0].text, /^\[feather-sidecar g1 1 peer\]/)

  const done = claude.parseLine(JSON.stringify({
    type: 'assistant', uuid: 'a1', timestamp: '2026-11-29T00:00:02Z',
    message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'All set.' }] },
  }))
  assert.equal(done.turnEnd, true)
})

test('codex parseLine emits structured turnEnd on task_complete and parses tool calls', () => {
  const tc = codex.parseLine(JSON.stringify({
    type: 'event_msg', timestamp: '2026-11-29T00:00:05Z',
    payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'Finished fixing bug.' },
  }))
  assert.equal(tc.turnEnd, true)
  assert.equal(tc.internal, true)
  assert.equal(tc.lastText, 'Finished fixing bug.')

  const call = codex.parseLine(JSON.stringify({
    type: 'response_item', timestamp: '2026-11-29T00:00:03Z',
    payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"ls"}' },
  }))
  assert.equal(call.content[0].type, 'tool_use')
  assert.equal(call.content[0].name, 'exec_command')
  assert.equal(call.content[0].input.cmd, 'ls')
})

test('omp parseLine normalizes toolCall and toolResult and emits turnEnd', () => {
  const call = omp.parseLine(JSON.stringify({
    type: 'message', id: 'm1', timestamp: '2026-11-29T00:00:01Z',
    message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: '/tmp/a' } }] },
  }))
  assert.equal(call.content[0].type, 'tool_use')
  assert.equal(call.turnEnd, undefined)

  const done = omp.parseLine(JSON.stringify({
    type: 'message', id: 'm2', timestamp: '2026-11-29T00:00:02Z',
    message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done!' }] },
  }))
  assert.equal(done.turnEnd, true)
})

test('agy parseLine hides instructions + FEATHER_READY and emits turnEnd', () => {
  const inst = agy.parseLine(JSON.stringify({
    step_index: 0, type: 'USER_INPUT', created_at: '2026-11-29T00:00:00Z',
    content: '<USER_REQUEST>\n[Feather session instructions]\nRules...\n</USER_REQUEST>',
  }))
  assert.equal(inst, null)

  const ready = agy.parseLine(JSON.stringify({
    step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-11-29T00:00:01Z',
    content: 'FEATHER_READY', tool_calls: [],
  }))
  assert.equal(ready, null)

  const real = agy.parseLine(JSON.stringify({
    step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-11-29T00:00:02Z',
    content: 'Here is the answer.', tool_calls: [],
  }))
  assert.equal(real.turnEnd, true)
  assert.equal(real.content[0].text, 'Here is the answer.')
})
