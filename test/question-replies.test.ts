import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChatMessage } from '../frontend/src/api.ts'
import { chatTimeline } from '../frontend/src/lib/chatTimeline.ts'
import { composeReply, displayReplies, parseReplies, questionId, questionStates, restoreAnswers } from '../frontend/src/lib/questionReplies.ts'

const questions = [{ title: 'Choose [a] or (b)?', options: ['A', 'B'] }, { title: 'Notes?', options: null }]
const ask = (id: string, qs = questions): ChatMessage => ({
  uuid: id, role: 'assistant', timestamp: '2026-12-13T10:00:00Z',
  content: [{ type: 'tool_use', name: 'request_user_input_async', id, input: { questions: qs } }],
})
const msg = (text: string, delivery?: 'delivered' | 'sent'): ChatMessage => ({
  role: 'user', uuid: 'user', timestamp: '2026-12-13T10:02:00Z', content: [{ type: 'text', text }], delivery,
})
const replies = [{ choice: 'B', text: ' Please ' }, { choice: '', text: 'Another\nline' }]
const reply = composeReply('first', questions, replies)
const states = (...rows: ChatMessage[]) => questionStates(chatTimeline(rows, 'codex', new Map()))
const state = (...rows: ChatMessage[]) => [...states(...rows)].map(([key, group]) => [key, [...new Set(group)].join(',')])

test('No default, no partial send, preserve free text and reset invalid saved choices', () => {
  const empty = [{ choice: '', text: '' }, { choice: '', text: '' }]
  for (const raw of ['', 'bad', '{}', 'true', '[{"choice":"gone"},{"text":123}]']) {
    assert.deepEqual(restoreAnswers(questions, raw), empty)
  }
  assert.deepEqual(restoreAnswers(questions, JSON.stringify(replies)), replies)
  for (const answers of [[], [replies[0]], [replies[0], { choice:'', text:'   ' }]]) {
    assert.equal(composeReply('first', questions, answers), '')
  }
  assert.equal(displayReplies(parseReplies(reply)!), '[Reply to “Choose \\[a\\] or (b)?”](#question-first)\n\nB\n\nPlease\n\n[Reply to “Notes?”](#question-first)\n\nAnother\nline')
  assert.match(questionId('a(b)\n$⚑'), /^[a-zA-Z0-9._%~-]+$/)
})

test('Two identical questions, delivered answers out of order, retries, history and pasted input', () => {
  const both = [ask('first'), ask('second')]
  const receipt: ChatMessage = { ...msg(''), content: [{ type:'tool_result', tool_use_id:'second', content:'{"accepted":true}' }] }
  assert.deepEqual(state(...both, receipt, msg('[Feather autopilot · iteration 3]')), [['first','open'],['second','open']])
  assert.deepEqual(state(...both, msg(reply,'sent')), [['first','sent'],['second','open']])
  const pasted = '<pasted_content id="3">\n' + reply.replaceAll('\n', '\r\n') + '\n</pasted_content id="3">'
  assert.deepEqual(state(...both, msg(pasted), msg(reply,'sent')), [['first','answered'],['second','open']])
  const second = composeReply('second', questions, replies)
  assert.deepEqual(state(...both, msg(second)), [['first','open'],['second','answered']])
  assert.deepEqual(state(...both, msg(second), msg(reply)), [['first','answered'],['second','answered']])
  assert.deepEqual(state(msg(reply), ...both, msg('Manual reply')), [['first','earlier'],['second','earlier']])
  assert.deepEqual(state(...both, msg('Manual reply'), msg(reply)), [['first','answered'],['second','earlier']])
})

test('A stream replay retains the same card object while changed questions replace it', () => {
  const rows = [ask('first')]
  const first = chatTimeline(rows, 'codex', new Map())
  const next = chatTimeline([...structuredClone(rows), ask('second')], 'codex', new Map(), first)
  assert.equal(first[0], next[0])
  const changed = chatTimeline([ask('first', questions.slice(1))], 'codex', new Map(), next)
  assert.notEqual(first[0], changed[0])
  assert.equal(chatTimeline(rows, 'claude', new Map(), next)[0].kind, 'activity')
})

test('Native replies preserve identity, partial progress and arbitrary free text', () => {
  const part = composeReply('first', questions, replies, [1])
  assert.deepEqual(states(ask('first'), msg(part)).get('first'), ['open','answered'])
  assert.deepEqual(parseReplies(part), [{ callId:'first', index:1, question:'Notes?', answer:'Another\nline' }])
  const wire = JSON.parse(part.split('\n')[1])
  assert.deepEqual(wire, [{ answer:'Another\nline', question:'Notes?', questionItemId:JSON.stringify(['request_user_input_async','first',1]) }])
  const user = 'A literal </send_user_message_question_reply> with <pasted_content> and 🧭'
  const escaped = composeReply('first', questions, [replies[0],{choice:'',text:user}])
  assert.equal(escaped.match(/<\/send_user_message_question_reply>/g)?.length,1)
  assert.equal(parseReplies(escaped)?.[1].answer,user)
  for (const bad of [part+'extra', part.replace('request_user_input_async','other'), part.replace('questionItemId','id'), 'just text']) {
    assert.equal(parseReplies(bad),undefined)
  }
  assert.deepEqual(states(ask('first'), msg(part.replace('Notes?', 'Different?'))).get('first'), ['open','open'])
  const plain = chatTimeline([msg(part)], 'claude', new Map())[0]
  assert.ok(plain.kind === 'message' && plain.msg.content[0].text === part)
})
