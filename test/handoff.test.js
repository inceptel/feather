import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { runFeatherCli } from '../bin/feather-cli'
import { withNote } from '../frontend/src/replies/format.ts'

const driver = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const group = { id: 'group-1', status: 'active', members: [{ sessionId: driver, role: 'driver', spawned: false }] }
const message = (uuid, text) => ({ uuid, role: 'user', content: [{ type: 'text', text }] })
const request = 'Check the chart labels.\nLeave the files unchanged.'
const replyTo = { id: 'chart', text: 'The chart has two axes.' }
const liked = { id: 'legend', text: 'The legend is visible.' }
const annotated = withNote(request, { replyTo, thumbsUp: [liked], liaison: true })
const history = [
  message('older', 'Which colors are used?'),
  message('source:2', '<pasted_content id="1">\n' + annotated + '\n</pasted_content id="1">'),
  { ...message('internal', 'Internal event'), internal: true },
  { ...message('assistant', 'A response'), role: 'assistant' },
  message('worker', '[feather-sidecar group-1 1 reader] "Progress"'),
  message('auto', '[Feather autopilot · iteration 3]\nContinue'),
  message('setup', '# AGENTS.md instructions'),
  message('bootstrap', 'You are the sole agent of a Feather chat'),
  { role: 'user', uuid: 'tool', content: [{ type: 'tool_result', content: 'Tool output' }, { type: 'text', text: 'Tool note' }] },
]

async function run(args, { session = driver, sessions = [{ id: driver }], messages = history, activeGroup = group, response } = {}) {
  const base = 'https://feather.invalid/demo'
  const reads = [], posts = []
  let out = '', err = ''
  const fetchImpl = async (url, opts = {}) => {
    const route = url.slice(base.length)
    if (opts.method === 'POST') {
      posts.push({ route, body: JSON.parse(opts.body) })
      return Response.json(response ?? (route === '/api/sidecar' ? { group } : { ok: true }))
    }
    reads.push(route)
    if (route === '/api/sessions?id=' + driver) return Response.json({ sessions })
    if (route === '/api/sessions/' + driver + '/messages?limit=500&view=chat') return Response.json({ messages })
    if (route === '/api/sidecar/group-1') return Response.json({ group: activeGroup })
    throw new Error('Unexpected request ' + route)
  }
  const code = await runFeatherCli(['sidecar', ...args], {
    env: { FEATHER_URL: base, FEATHER_SESSION_ID: session }, fetchImpl,
    stdout: { write: s => { out += s } }, stderr: { write: s => { err += s } },
  })
  return { code, out, err, reads, posts }
}

const input = task => JSON.parse(task.split('\n').find(line => line.startsWith('{')))
const spawn = ['spawn', '--source', 'last', '--task', 'Check the horizontal axis.']
const add = ['add', '--group', group.id, '--source', 'older', '--task', 'List the colors.']

test('nested help works outside a chat and never queues a worker', async () => {
  for (const args of [['spawn', '--help'], ['spawn', '--role', 'reader', '-h'], ['add', '--help'], ['close', '--group', group.id, '--help']]) {
    const result = await run(args, { session: '' })
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /--source last\|<message-id>/)
    assert.deepEqual(result.reads, [])
    assert.deepEqual(result.posts, [])
  }
  assert.deepEqual((await run(['spawn', '--help'])).posts, [])
})

test('spawn shares only the selected input with the peer and prints its reusable ID', async () => {
  const result = await run([...spawn, '--role', 'reader', '--agent', 'omp', '--model', 'example/small:1', '--cwd', '.'])
  assert.equal(result.code, 0, result.err)
  assert.equal(result.posts.length, 1)
  const [{ route, body }] = result.posts
  assert.equal(route, '/api/sidecar')
  assert.equal(body.driverSessionId, driver)
  assert.equal(body.cwd, process.cwd())
  assert.equal(body.task, spawn.at(-1))
  const [peer] = body.peers
  assert.equal(peer.role, 'reader')
  assert.equal(peer.agent, 'omp')
  assert.equal(peer.model, 'example/small:1')
  assert.deepEqual(input(peer.task), { id: 'source:2', text: request, inReplyTo: replyTo })
  assert.ok(peer.task.includes(body.task))
  assert.match(peer.task, /no additional permissions/)
  assert.match(peer.task, /--to driver/)
  assert.doesNotMatch(peer.task, /legend is visible|saved chat preference|Tool output/)
  assert.match(result.out, /group-1/)
  assert.match(result.out, /source:2/)
  assert.doesNotMatch(result.out + result.err, /chart labels|axes/)
})

test('add pins an older ID, honors the actual driver role and passes per-worker options', async () => {
  const activeGroup = { ...group, members: [{ ...group.members[0], role: 'coordinator' }] }
  const result = await run([...add, '--role=palette', '--agent=claude', '--model=example-2', '--cwd=bin'], { activeGroup })
  assert.equal(result.code, 0, result.err)
  assert.equal(result.posts.length, 1)
  const [{ route, body }] = result.posts
  assert.equal(route, '/api/sidecar/group-1/peers')
  assert.equal(body.model, 'example-2')
  assert.equal(body.cwd, path.resolve('bin'))
  assert.equal(body.role, 'palette')
  assert.equal(body.agent, 'claude')
  assert.deepEqual(input(body.task), { id: 'older', text: 'Which colors are used?' })
  assert.match(body.task, /--to coordinator/)
})

test('a structured reply forwards only its question and answer', async () => {
  const answer = { question: 'Which units?', answer: 'Meters' }
  const rows = [{ ...answer, questionItemId: JSON.stringify(['request_user_input_async', 'call', 0]) }]
  const content = '<send_user_message_question_reply>\n' + JSON.stringify(rows) + '\n</send_user_message_question_reply>'
  const result = await run(spawn, { messages: [{ uuid: 'reply', role: 'user', content }] })
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(input(result.posts[0].body.peers[0].task), { id: 'reply', answers: [answer] })
})

test('a plain task or model selection has no transcript lookup, and -- ends option parsing', async () => {
  const result = await run(['spawn', '--model', 'model.a', '--', 'Describe', '--help'])
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(result.reads, [])
  assert.deepEqual(result.posts[0].body.peers, [{ role: 'peer', agent: 'codex', task: 'Describe --help', model: 'model.a' }])
  const ordinary = await run(['add', '--group', group.id, '--task', 'Count labels.'])
  assert.equal(ordinary.code, 0, ordinary.err)
  assert.deepEqual(ordinary.reads, [])
  assert.deepEqual(ordinary.posts[0].body, { role: 'peer', agent: 'codex', task: 'Count labels.', cwd: process.cwd() })
})

async function refused(args, options, pattern) {
  const result = await run(args, options)
  assert.equal(result.code, 1, result.out)
  assert.match(result.err, pattern)
  assert.deepEqual(result.posts, [])
  return result
}

test('missing, ambiguous, nonhuman and unsafe sources fail without sharing a different message', async () => {
  for (const id of ['absent', 'assistant', 'worker', 'auto', 'setup', 'bootstrap', 'internal', 'tool']) {
    await refused(['spawn', '--source', id, '--task', 'Read labels.'], {}, /No matching human/)
  }
  await refused(add, { messages: [...history, message('older', 'Different request')] }, /Ambiguous/)
  for (const text of ['x'.repeat(6500), 'password = [redacted]', '{"password":"[redacted]"}',
    withNote('Check this', { replyTo: { id: 'x', text: 'secret: [redacted]' } })]) {
    const result = await refused(spawn, { messages: [...history, message('unsafe', text)] }, /potentially sensitive/)
    assert.ok(!result.err.includes(text))
  }
})

test('source sharing is limited to the current direct chat and an active group it drives', async () => {
  for (const row of [null, { id: other }, { archived: true }, { automated: true }, { isSidecarPeer: true }, { autopilot: { enabled: true } }]) {
    const result = await refused(spawn, { sessions: row ? [{ id: driver, ...row }] : [] }, /direct chat/)
    assert.deepEqual(result.reads, ['/api/sessions?id=' + driver])
  }
  await refused([...spawn, '--id', other], {}, /driver chat/)
  await refused([...spawn, '--id', driver], { session: '' }, /driver chat/)
  for (const activeGroup of [null, { ...group, status: 'done' }, { ...group, members: [{ sessionId: driver, role: 'reader', spawned: true }] }]) {
    const result = await refused(add, { activeGroup }, /active driver/)
    assert.deepEqual(result.reads, ['/api/sidecar/group-1'])
  }
})

test('invalid inputs never start a worker', async () => {
  await refused(['spawn', '--source', 'last'], {}, /--task/)
  await refused([...spawn, 'Do not edit'], {}, /Quote the full --task/)
  await refused(['spawn', '--task', 'Read labels.', '--source'], {}, /--source/)
  await refused(['spawn', '--agent', 'unknown'], {}, /--agent/)
  await refused(['spawn', '--model=-invalid'], {}, /--model/)
  await refused(['spawn', '--model', 'two words'], {}, /--model/)
  await refused(['add', '--role', 'reader'], {}, /--group/)
  await refused(['spawn', '--cwd', 'package.json'], {}, /--cwd/)
})

test('an unconfirmed response never causes a retry or a success receipt', async () => {
  for (const args of [spawn, add, ['close', '--group', group.id]]) {
    const result = await run(args, { response: {} })
    assert.equal(result.code, 1)
    assert.equal(result.posts.length, 1)
    assert.equal(result.out, '')
  }
})

test('close uses the upstream delete route and requires the group driver', async () => {
  const close = ['close', '--group', group.id]
  await refused(close, { session: other }, /active driver/)
  await refused(close, { session: '' }, /driver chat/)
  const result = await run(close)
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(result.posts, [{ route: '/api/sidecar/group-1/delete', body: {} }])
})
