import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { inspect } from 'node:util'
import pty from 'node-pty'
import { captureStatusRows, tmuxPaste, tmuxRun } from '../server/tmux.js'
import { attachTerminalWebSocket } from '../server/ws-terminal.js'
import { listAgents } from '../server/harnesses/index.js'
import { failingServer, failingTmux, marker, startError } from './failed-launch.js'

function failure(run, check) {
  try { run() } catch (error) {
    check(inspect(error, { showHidden: true, depth: null }), JSON.stringify(error))
    for (const key of ['cmd', 'spawnargs', 'cause', 'stdout', 'stderr', 'output']) assert.ok(!(key in error))
    return error
  }
  assert.fail('Expected a failed tmux call')
}

test('tmux errors carry only the operation and exit details, even for an echoed paste or a signal', t => {
  const { root, check } = failingTmux(t)
  for (const subcommand of ['new-session', 'set-option', 'send-keys', 'respawn-pane', 'paste-buffer']) {
    const err = failure(() => tmuxRun([subcommand, marker]), check)
    assert.equal(err.subcommand, subcommand)
    assert.equal(err.exitCode, 200)
  }
  assert.equal(failure(() => tmuxPaste('example', marker, 'example'), check).subcommand, 'load-buffer')
  assert.equal(failure(() => tmuxRun(['respawn-window', marker]), check).signal, 'SIGTERM')
  assert.equal(failure(() => tmuxRun([marker]), check).subcommand, 'unknown')
  const missing = { env: { PATH: path.join(root, 'missing') } }
  assert.equal(failure(() => tmuxRun(['new-session', marker], missing), check).code, 'ENOENT')
})

test('temporary spawn failures retry before the sanitized error preserves EAGAIN', t => {
  const { check, logs } = failingTmux(t)
  let attempts = 0
  const mock = t.mock.method(childProcess, 'execFileSync', () => {
    attempts++
    throw Object.assign(new Error(marker), { code: 'EAGAIN', cmd: marker, spawnargs: [marker] })
  })
  syncBuiltinESMExports()
  try {
    assert.equal(failure(() => tmuxRun(['new-session', marker]), check).code, 'EAGAIN')
    assert.ok(attempts > 1)
    assert.equal(logs.length, 1)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('footer reads, agent probes and terminal startup discard raw process errors', async t => {
  const { check, logs } = failingTmux(t)
  assert.equal((await captureStatusRows([marker])).size, 0)
  assert.equal((await captureStatusRows([marker + '\0'])).size, 0)
  await listAgents()
  t.mock.method(pty, 'spawn', () => { throw Object.assign(new Error(marker), { code: 'EACCES' }) })
  const wss = attachTerminalWebSocket(new EventEmitter(), { config: { home: marker } })
  const close = t.mock.fn()
  wss.emit('connection', { close }, { url: '/api/shell' })
  wss.close()
  check(inspect(close.mock.calls))
  assert.equal(close.mock.calls[0].arguments[0], 1011)
  assert.ok(logs.some(line => line.includes('exit 200')))
  assert.ok(logs.some(line => line.includes('exit 7')))
  assert.ok(logs.some(line => line.includes('EACCES')))
})

test('failed creation, deferred send, and resuming an imported session return just the retry message', async t => {
  const { base, root, id, check, logs } = await failingServer(t)
  const post = (route, body) => fetch(base + '/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  async function expectFailure(route, body) {
    const response = await post(route, body)
    const text = await response.text()
    check(text)
    assert.equal(response.status, 500)
    assert.ok(text === JSON.stringify({ error: startError }))
    assert.ok(logs.at(-1).includes('new-session failed: exit 200'))
  }
  const { sessions } = await (await fetch(base + '/api/sessions')).json()
  assert.ok(sessions.some(session => session.id === id && session.agent === 'codex'))
  await expectFailure('sessions/' + id + '/resume', {})
  await expectFailure('sessions/' + id + '/send', { text: marker })
  const deferred = await (await post('chats', { agent: 'codex', deferredStart: true })).json()
  await expectFailure('sessions/' + deferred.id + '/send', { text: marker })
  for (const agent of ['codex', 'claude', 'agy', 'omp']) {
    await expectFailure(agent === 'claude' ? 'sessions' : 'chats', { agent, prompt: marker })
  }
  assert.ok(fs.readdirSync(path.join(root, 'state', 'tokens')).length >= 6)
  assert.ok(fs.readFileSync(path.join(root, 'state', 'prompts', id + '.md'), 'utf8').includes(marker))
})
