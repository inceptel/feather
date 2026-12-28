import { test } from 'node:test'
import assert from 'node:assert/strict'
import claude from '../server/harnesses/claude.js'
import codex from '../server/harnesses/codex.js'
import omp, { OMP_GATEWAY_COMMAND, isOmpReadyScreen, ompGatewayModelsConfig, waitForOmpReady } from '../server/harnesses/omp.js'
import agy, { agyTranscriptPath, agyTrustDialogShown, ensureAgyInputReady, ensureAgyTrust, waitForAgyReady } from '../server/harnesses/agy.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listAgents } from '../server/harnesses/index.js'

test('agent labels follow CLI replacements without a server restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-agent-bin-'))
  const oldPath = process.env.PATH
  t.after(() => {
    process.env.PATH = oldPath
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.env.PATH = dir
  const bin = path.join(dir, 'codex')
  const install = version => {
    fs.writeFileSync(bin + '.new', `#!/bin/sh\necho probe >> "$0.calls"\necho codex-cli ${version}\n`, { mode: 0o755 })
    fs.renameSync(bin + '.new', bin)
  }
  const getCodex = async () => (await listAgents()).find(a => a.id === 'codex')
  install('1.0')
  const [first, concurrent] = await Promise.all([getCodex(), getCodex()])
  assert.equal(first.label, 'Codex codex-cli 1.0')
  assert.equal(concurrent.label, first.label)
  assert.equal((await getCodex()).label, first.label)
  assert.equal(fs.readFileSync(bin + '.calls', 'utf8'), 'probe\n')
  install('1.1')
  assert.equal((await getCodex()).label, 'Codex codex-cli 1.1')
  assert.equal(first.label, 'Codex codex-cli 1.0')
  fs.unlinkSync(bin)
  assert.equal((await getCodex()).available, false)
  install('1.2')
  assert.equal((await getCodex()).label, 'Codex codex-cli 1.2')
})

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

  const imgRes = omp.parseLine(JSON.stringify({
    type: 'message', id: 'm3', timestamp: '2026-11-29T00:00:03Z',
    message: {
      role: 'toolResult', toolCallId: 'tc1', toolName: 'read',
      content: [{ type: 'text', text: 'Loaded image' }, { type: 'image', mimeType: 'image/png', data: 'QUJD' }],
    },
  }))
  assert.deepEqual(imgRes.content[0].content, [
    { type: 'text', text: 'Loaded image' },
    { type: 'image', mimeType: 'image/png', data: 'QUJD' },
  ])
})

test('omp gateway config includes venice and waitForOmpReady waits past blank Bun startup', async () => {
  assert.ok(OMP_GATEWAY_COMMAND.includes('-u VENICE_API_KEY'))
  const yml = ompGatewayModelsConfig({ model: 'anthropic/claude-opus-5-5', baseUrl: 'http://127.0.0.1:4000', tokenCommand: '!cat /tmp/t' })
  assert.match(yml, /"venice":/)

  assert.equal(isOmpReadyScreen(null), false)
  assert.equal(isOmpReadyScreen(''), false)
  assert.equal(isOmpReadyScreen(' π > ◒ DeepSeek V4.1 Flash 1214 Unrestricted\n╰─ '), true)

  const frames = [null, null, 'loading...', ' π > ◒ DeepSeek V4.1 Flash 1214 Unrestricted\n╰─ ']
  let idx = 0
  const ok = await waitForOmpReady({
    id: '44444444-4444-4444-8444-444444444444', timeoutMs: 500, pollMs: 5, settleMs: 0,
    isActiveImpl: () => true,
    captureImpl: () => frames[Math.min(idx++, frames.length - 1)],
    pauseImpl: ms => new Promise(r => setTimeout(r, ms)),
  })
  assert.equal(ok, true)
  assert.ok(idx >= 4)

  const dead = await waitForOmpReady({
    id: '44444444-4444-4444-8444-444444444444', timeoutMs: 200, pollMs: 5, settleMs: 0,
    isActiveImpl: () => false,
    captureImpl: () => null,
    pauseImpl: ms => new Promise(r => setTimeout(r, ms)),
  })
  assert.equal(dead, false)
})

test('agy parseLine hides instructions + FEATHER_READY, preserves GENERIC media, and emits turnEnd', () => {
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

  const mediaRes = agy.parseLine(JSON.stringify({
    step_index: 500, type: 'GENERIC', status: 'DONE', created_at: '2026-12-19T22:09:55Z',
    content: 'Created At: 2026-12-19T22:09:55Z\nCompleted At: 2026-12-19T22:09:55Z\nShowing binary file of type image/png (MediaResolution=high)',
    media: [{ mime_type: 'image/jpeg', uri: '/home/user/.gemini/antigravity-cli/brain/x/.tempmediaStorage/media_1.jpg' }],
  }))
  assert.equal(mediaRes.content[0].tool_use_id, 'agy-500')
  assert.deepEqual(mediaRes.content[0].content, [
    { type: 'text', text: 'Showing binary file of type image/png (MediaResolution=high)' },
    { type: 'image_file', path: '/home/user/.gemini/antigravity-cli/brain/x/.tempmediaStorage/media_1.jpg', mimeType: 'image/jpeg' },
  ])
})

// BUG #2: agy answers the `-i` instructions (FEATHER_READY) while its TUI still shows the folder trust
// dialog, so the first user message was pasted into the dialog and lost.
const TRUST_SCREEN = 'Accessing workspace:\n\nDo you trust the contents of this project?\n\n> Yes, I trust this folder\n  No, exit\n'

function agyFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-agy-ready-'))
  const config = { harness: { agyBrainDir: path.join(root, 'cli', 'brain'), agySessionsDir: path.join(root, 'sessions') } }
  return { root, config }
}

test('ensureAgyTrust adds the chat folder to agy trustedWorkspaces once and keeps other settings', () => {
  const { root, config } = agyFixture()
  try {
    const cfg = path.join(root, 'cli', 'settings.json')
    fs.mkdirSync(path.dirname(cfg), { recursive: true })
    fs.writeFileSync(cfg, JSON.stringify({ model: 'X', trustedWorkspaces: ['/a'] }))
    ensureAgyTrust('/b/new-chat', config)
    ensureAgyTrust('/b/new-chat', config)
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { model: 'X', trustedWorkspaces: ['/a', '/b/new-chat'] })
    fs.rmSync(cfg)
    ensureAgyTrust('/c', config)
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')).trustedWorkspaces, ['/c'], 'creates settings.json when missing')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('waitForAgyReady is not ready while the trust dialog covers the TUI, and accepts the dialog', async () => {
  const { root, config } = agyFixture()
  try {
    const id = '44444444-4444-4444-8444-444444444444'
    const uuid = '55555555-5555-4555-8555-555555555555'
    fs.mkdirSync(path.join(config.harness.agySessionsDir, id), { recursive: true })
    fs.writeFileSync(path.join(config.harness.agySessionsDir, id, 'cli.log'), `I1129 x] Created conversation ${uuid}\n`)
    const fpath = agyTranscriptPath(config.harness.agyBrainDir, uuid)
    fs.mkdirSync(path.dirname(fpath), { recursive: true })
    fs.writeFileSync(fpath, JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'FEATHER_READY' }) + '\n')

    assert.equal(agyTrustDialogShown(TRUST_SCREEN), true)
    assert.equal(agyTrustDialogShown('> Auto mode'), false)

    // Dialog never goes away: FEATHER_READY in the transcript must NOT open the gate.
    let accepts = 0
    const blocked = await waitForAgyReady({
      id, entry: {}, config, timeoutMs: 120, pollMs: 5, settleMs: 0,
      isActiveImpl: () => true, captureImpl: () => TRUST_SCREEN, acceptTrustImpl: () => { accepts++ }, pauseImpl: ms => new Promise(r => setTimeout(r, ms)),
    })
    assert.equal(blocked, false)
    assert.ok(accepts >= 1, 'trust dialog should be confirmed with Enter')

    // Dialog closes after Enter: the gate opens.
    let screen = TRUST_SCREEN
    const ok = await waitForAgyReady({
      id, entry: {}, config, timeoutMs: 2000, pollMs: 5, settleMs: 0,
      isActiveImpl: () => true, captureImpl: () => screen, acceptTrustImpl: () => { screen = '> ' }, pauseImpl: ms => new Promise(r => setTimeout(r, ms)),
    })
    assert.equal(ok, true)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('ensureAgyInputReady clears a lingering trust dialog before paste and fails closed if stuck', async () => {
  const id = '66666666-6666-4666-8666-666666666666'
  const fastPause = (ms) => new Promise(r => setTimeout(r, Math.min(ms, 5)))
  // Fast path: no trust dialog -> immediate true without pressing Enter
  let accepts = 0
  assert.equal(await ensureAgyInputReady(id, {
    captureImpl: () => '> Auto mode', acceptTrustImpl: () => { accepts++ }, pauseImpl: fastPause,
  }), true)
  assert.equal(accepts, 0)

  // Stale standby or resumed chat stuck behind trust dialog -> accepts dialog and waits until clear
  let screen = TRUST_SCREEN
  assert.equal(await ensureAgyInputReady(id, {
    timeoutMs: 200, pollMs: 5,
    captureImpl: () => screen, acceptTrustImpl: () => { accepts++; screen = '> Auto mode' }, pauseImpl: fastPause,
  }), true)
  assert.equal(accepts, 1)

  // Dialog refuses to close -> returns false so sendToChat aborts with 503 instead of swallowing user text
  assert.equal(await ensureAgyInputReady(id, {
    timeoutMs: 40, pollMs: 5,
    captureImpl: () => TRUST_SCREEN, acceptTrustImpl: () => {}, pauseImpl: fastPause,
  }), false)
})

test('codex extractMeta distinguishes interactive TUI chats from programmatic subcalls and internal subagents', () => {
  const mk = (metaPayload, userText) => Buffer.from([
    JSON.stringify({ type: 'session_meta', payload: metaPayload }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: userText }] } }),
  ].join('\n'))

  const tui = codex.extractMeta(mk({ cwd: '/home/user/projects/c1', source: 'cli', originator: 'codex-tui' }, 'Help me debug'))
  assert.equal(tui.isWorker, false)
  assert.equal(tui.isSubcall, false)

  const astra = codex.extractMeta(mk({ cwd: '/home/user/projects/new-chat-483', source: 'vscode', originator: 'codex_cli_rs' }, 'You are **GPT-6.3-Astra**, Lead CAD Designer'))
  assert.equal(astra.isWorker, false)
  assert.equal(astra.isSubcall, true)
  assert.equal(astra.subcallRole, 'astra')

  const execCall = codex.extractMeta(mk({ cwd: '/home/user/projects/new-chat-539/sub', source: 'exec', originator: 'codex_exec' }, 'Summarize diff'))
  assert.equal(execCall.isWorker, false)
  assert.equal(execCall.isSubcall, true)
  assert.equal(execCall.subcallRole, 'codex')

  const guardian = codex.extractMeta(mk({ cwd: '/home/user/projects/c1', source: { subagent: { other: 'guardian' } }, originator: 'codex_cli_rs', parent_thread_id: '01a2-parent' }, 'The following is the Codex agent history'))
  assert.equal(guardian.isWorker, true)
  assert.equal(guardian.isSubcall, false)
})
