import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createFeatherServer } from '../server/index.js'
import { createInboxService } from '../server/core/inbox.js'
import { createChatSender } from '../server/core/chat-send.js'
import { createLlmClient } from '../server/core/llm.js'
import { createPhoneAlerts } from '../server/core/phone-alerts.js'
import { chatAlert, HOUR, SETTLE } from '../server/core/phone-alert-rules.js'

const base = 'https://app.example.org/desk/'
const at = Date.parse('2026-03-01T12:00:00Z')
const user = (delay = 120_000, content = 'Plan a walk') => ({ role: 'user', content, timestamp: new Date(at - delay).toISOString() })
const answer = (content = '**Try** [this path](https://example.org).') =>
  ({ role: 'assistant', content, timestamp: new Date(at).toISOString() })
const card = { source: 'chat', sessionId: randomUUID(), id: 'walk', updatedAt: at, unread: true }
const session = { title: 'The walk' }

function temporary(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-alerts-'))
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }))
  return stateDir
}

function example(t) {
  const stateDir = temporary(t)
  const config = { stateDir }
  const clock = { value: at - HOUR }
  const now = () => clock.value
  const meta = {}, pages = {}, calls = []
  const chatsState = { read: () => meta }
  const chats = { getMessages: id => pages[id] }
  const llm = createLlmClient({ gateways: [], home: stateDir })
  const inbox = createInboxService({ file: path.join(stateDir, 'inbox.json'), chatsState, llm, nowFn: now })
  const webPush = {
    validate: async sub => sub,
    send: async (device, payload) => { calls.push({ device, payload }); return 201 },
  }
  const create = () => createPhoneAlerts({ config, now, webPush, inbox, chats, chatsState })
  const service = create()
  t.after(() => service.close())
  const add = name => service.subscribe({ name, ...service.key(), subscription: { endpoint: 'https://push.example.org/' + name } }, base)
  function reply(messages = [user(), answer()]) {
    const sessionId = randomUUID()
    meta[sessionId] = { ...session }
    pages[sessionId] = { messages }
    clock.value = at
    return inbox.upsertCard({ ...card, id: randomUUID(), sessionId })
  }
  return { service, clock, config, calls, stateDir, webPush, add, create, reply, inbox, pages, meta }
}

test('waits a minute and skips fast answers except questions, even without a summary provider', async t => {
  const check = (delay, patch = {}) => chatAlert({ ...card, ...patch }, session, { messages: [user(delay), answer()] }, at + SETTLE)
  assert.equal(check(119_999), null)
  assert.equal(check(120_000).body, 'Try this path.')
  assert.equal(check(100, { question: 'Which day?' }).body, 'Needs you: Which day?')
  const { service, clock, calls, add, inbox, reply } = example(t)
  await add('Phone')
  const { sessionId } = reply([user(100), answer('Red or blue?')])
  const saved = await inbox.recordTurnEnd(sessionId, 'Red or blue?')
  assert.equal(saved.gateway, 'fallback')
  clock.value = at + SETTLE - 1
  await service.tick()
  assert.equal(calls.length, 0)
  clock.value++
  await service.tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].payload, {
    web_push: 8030,
    notification: { title: 'The walk', body: 'Needs you: Red or blue?', lang: 'en', navigate: base + '#' + sessionId, tag: base + '#' + sessionId },
  })
})

test('opening a chat keeps the question in Needs you and cancels its pending alert', async t => {
  const { service, clock, calls, add, inbox, reply } = example(t)
  await add('Phone')
  const { sessionId } = reply([user(100), answer('Red or blue?')])
  const question = await inbox.recordTurnEnd(sessionId, 'Red or blue?')
  assert.equal(question.kind, 'needs_you')
  assert.equal(inbox.clearForSession(sessionId, { opened: true }).cleared, 0)
  assert.equal(inbox.actionCount(), 1)
  assert.equal(inbox.unreadCount(), 0)
  clock.value += SETTLE
  await service.tick()
  assert.equal(calls.length, 0)
  assert.deepEqual(inbox.clearForSession(sessionId).ids, [question.id])
  assert.equal(inbox.actionCount(), 0)
})

test('only replies to human input qualify, with a final answer and an unread card', () => {
  const pick = (c, s, messages = [user(), answer()], working = false) => chatAlert(c, s, { messages, working }, at + SETTLE)
  for (const patch of [{ unread: false }, { archived: true }, { source: 'digest' }, { snoozedUntil: at + HOUR }, { updatedAt: at - 6 * HOUR }]) {
    assert.equal(pick({ ...card, ...patch }, session), null)
  }
  for (const flag of ['standby', 'archived', 'automated', 'isSidecarPeer', 'lastInputAutomated', 'autopilot']) {
    assert.equal(pick(card, { ...session, [flag]: true }), null)
  }
  for (const messages of [
    [], [answer()], [user()], [user(), answer(), user()], [user(), { ...answer(), phase: 'commentary' }],
    [user(), answer([{ type: 'text', text: 'Starting' }, { type: 'tool_use' }])],
    [user(), { ...answer(), aborted: true }], [user(), user(2000, '[feather-sidecar g 1 peer] hi'), answer()],
    [user(120_000, '# AGENTS.md\nKeep working'), answer()],
  ]) assert.equal(pick(card, session, messages), null)
  assert.equal(pick(card, session, [user(), answer()], true), null)
  assert.equal(pick(card, session, [user(), user(2, [{ type: 'tool_result', content: 'ok' }]), answer()]).title, 'The walk')
})

test('scheduled and sidecar sends mark an ordinary chat until the next manual input', async () => {
  const id = randomUUID()
  let state = { [id]: {} }
  const sender = createChatSender({
    chatsState: { read: () => state, update: fn => { state = fn(state) } },
    tmuxIsActiveImpl: () => true, resolveAdapter: () => ({}), readyPromises: new Map(),
    watchWhenReady() {}, deliverToTmuxImpl: async () => ({ observed: true }),
  })
  for (const opts of [{ scheduled: true }, { automatic: true }]) {
    await sender.sendToChat(id, 'Check the forecast', opts)
    assert.equal(state[id].lastInputAutomated, true)
    await sender.sendToChat(id, 'What about tomorrow?')
    assert.ok(!state[id].lastInputAutomated)
  }
})

test('alerts start off, never replay older answers to a new device, and stop after removal', async t => {
  const { service, clock, stateDir, add, reply, calls } = example(t)
  service.start()
  assert.deepEqual(service.status(), { readOnly: false, publicKey: null, devices: [] })
  assert.deepEqual(fs.readdirSync(stateDir), [])
  reply()
  clock.value = at + 1
  const { devices } = await add('Browser')
  assert.equal((await add('Browser')).devices.length, 1)
  clock.value += SETTLE
  await service.tick()
  assert.equal(calls.length, 0)
  service.remove(devices[0].id)
  assert.deepEqual(service.status().devices, [])
  await service.tick()
  assert.equal(calls.length, 0)
  for (const file of fs.readdirSync(stateDir)) {
    assert.equal(fs.statSync(path.join(stateDir, file)).mode & 0o777, 0o600)
  }
})

test('a read cancels delivery even while another device request is pending, and ticks never overlap', async t => {
  const { service, clock, inbox, reply, add, webPush, calls } = example(t)
  await add('Browser')
  for (let i = 0; i < 3; i++) reply()
  clock.value += SETTLE
  const [first, second, third] = inbox.list()
  inbox.mark(first.id, { unread: false })
  const { resolve, promise } = Promise.withResolvers()
  webPush.send = async (_, payload) => { calls.push(payload); await promise; return 201 }
  const running = service.tick()
  assert.equal(calls.length, 1)
  await service.tick()
  inbox.clearForSession(third.sessionId)
  resolve()
  await running
  assert.deepEqual(calls.map(c => c.notification.navigate), [base + '#' + second.sessionId])
})

test('one alert across two devices counts once, with a rolling hourly cap and durable deduplication', async t => {
  const { service, create, clock, calls, reply, add, stateDir } = example(t)
  await add('Phone')
  await add('Laptop')
  for (let i = 0; i < 13; i++) reply()
  clock.value += SETTLE
  await service.tick()
  assert.equal(calls.length, 24)
  const next = create()
  assert.ok(service.status().publicKey === next.status().publicKey)
  await next.tick()
  assert.equal(calls.length, 24)
  clock.value += HOUR
  await next.tick()
  assert.equal(calls.length, 26)
  assert.equal(new Set(calls.map(c => c.payload.notification.navigate)).size, 13)
  assert.ok(!fs.readFileSync(path.join(stateDir, 'phone-alerts-sent.json'), 'utf8').includes('Try this path'))
})

test('discard expired subscriptions, retry transient delivery failures and enforce a device limit', async t => {
  const { service, clock, calls, reply, add, webPush } = example(t)
  const { devices } = await add('Phone')
  const send = webPush.send
  webPush.send = async () => 503
  reply()
  clock.value += SETTLE
  await service.tick()
  webPush.send = send
  await service.tick()
  assert.equal(calls.length, 1)
  webPush.send = async () => 410
  await assert.rejects(service.test(devices[0].id), { status: 410 })
  assert.equal(service.status().devices.length, 0)
  for (let i = 0; i < 8; i++) await add('Device-' + i)
  await assert.rejects(add('Another'), { status: 409 })
})

test('the existing origin and read-only guards protect device actions and status never returns secrets', async t => {
  const deliveries = []
  const webPush = { validate: async s => s, send: async (_, payload) => { deliveries.push(payload); return 201 } }
  const keys = new Set()
  for (const origin of ['', base, 'readonly']) {
    const dir = temporary(t)
    const readOnly = origin === 'readonly'
    const server = createFeatherServer({ HOME: dir, FEATHER_STATE_DIR: dir, FEATHER_LLM_GATEWAYS: '[]',
      FEATHER_READ_ONLY: readOnly ? '1' : '0', FEATHER_PUBLIC_ORIGIN: readOnly ? '' : origin }, { webPush })
    await new Promise(resolve => server.server.listen(0, '127.0.0.1', resolve))
    const local = 'http://127.0.0.1:' + server.server.address().port
    const root = local + '/api/phone-alerts'
    const post = (path, body = {}, from = local) => fetch(root + '/' + path, {
      method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    try {
      const first = await fetch(root)
      assert.equal(first.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await first.json(), { publicKey: null, devices: [], readOnly })
      assert.equal((await post('key', {}, 'https://unrelated.example.org')).status, 403)
      if (readOnly) {
        for (const route of ['key','test','subscribe','unsubscribe']) assert.equal((await post(route)).status, 403)
        continue
      }
      const { publicKey } = await (await post('key')).json()
      keys.add(publicKey)
      const enrollment = { publicKey, name: 'Browser', subscription: { endpoint: 'https://push.example.org/subscriptions/1' }, scope: '/app/' }
      assert.equal((await post('subscribe', { ...enrollment, scope: '//outside.example.org/' })).status, 400)
      assert.equal((await post('subscribe', { ...enrollment, publicKey: 'outdated' })).status, 409)
      const data = await (await post('subscribe', enrollment)).json()
      assert.deepEqual(Object.keys(data.devices[0]).sort(), ['addedAt','id','name'])
      assert.deepEqual(Object.keys(data).sort(), ['devices','publicKey','readOnly'])
      const { id } = data.devices[0]
      assert.equal((await post('test', { id })).status, 200)
      assert.equal(deliveries.at(-1).notification.navigate, origin || local + '/app/')
      assert.equal((await post('unsubscribe', { id })).status, 200)
      assert.equal((await post('test', { id })).status, 404)
      fs.writeFileSync(path.join(dir,'phone-alerts-keys.json'), 'malformed state')
      const broken = await fetch(root)
      assert.equal(broken.status, 500)
      assert.ok(!(await broken.text()).includes('malformed'))
    } finally { server.close() }
  }
  assert.equal(keys.size, 2)
})

test('the server timer reads an actual transcript and opens the canonical chat once', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: at - HOUR })
  const root = temporary(t)
  const id = randomUUID(), alias = randomUUID()
  const directory = path.join(root, '.codex', 'sessions')
  fs.mkdirSync(directory, { recursive: true })
  const chat = { agent: 'codex', title: 'Day hike', cwd: root, externalId: alias, ownedByV3: true }
  fs.writeFileSync(path.join(root, 'chats.json'), JSON.stringify({ [id]: chat }))
  const messages = [
    { type: 'response_item', timestamp: user().timestamp,
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Choose a route' }] } },
    { type: 'response_item', timestamp: answer().timestamp,
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Follow the red trail.' }] } },
    { type: 'event_msg', timestamp: answer().timestamp, payload: { type: 'task_complete', last_agent_message: 'Follow the red trail.' } },
  ]
  fs.writeFileSync(path.join(directory, 'rollout-' + alias + '.jsonl'), messages.map(m => JSON.stringify(m) + '\n').join(''))
  const calls = []
  const webPush = { validate: async x => x, send: async (_, p) => { calls.push(p.notification); return 201 } }
  const server = createFeatherServer({ HOME: root, FEATHER_STATE_DIR: root, FEATHER_LLM_GATEWAYS: '[]' }, { webPush })
  try {
    const { phoneAlerts, inbox } = server.services
    phoneAlerts.start()
    await phoneAlerts.subscribe({ ...phoneAlerts.key(), subscription: { endpoint: 'https://push.example.org/demo' } }, base)
    t.mock.timers.setTime(at)
    await inbox.recordTurnEnd(id, 'Follow the red trail.')
    t.mock.timers.tick(SETTLE - 1)
    assert.equal(calls.length, 0)
    t.mock.timers.tick(1)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls.map(c => [c.title, c.body, c.navigate]), [['Day hike', 'Follow the red trail.', base + '#' + id]])
    t.mock.timers.tick(15_000)
    assert.equal(calls.length, 1)
  } finally { server.close() }
})
