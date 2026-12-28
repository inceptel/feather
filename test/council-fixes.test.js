import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createOriginGuard } from '../server/security.js'
import { createJsonState, isRecord } from '../server/state.js'
import { createAutopilot } from '../server/core/autopilot.js'
import { createScheduler } from '../server/core/scheduler.js'
import { createFeatherServer } from '../server/index.js'
import { isAgyReadyInTranscript } from '../server/harnesses/agy.js'
import { deliverToTmux, killTmux, launchInTmux, sendTerminalKeys, tmuxCapture, tmuxCaptureText, tmuxIsActive } from '../server/tmux.js'

test('origin guard blocks DNS rebinding Host, Origin: null, and cross-origin while allowing loopback, publicOrigin, and CLI', () => {
  const guard = createOriginGuard({ publicOrigin: 'https://allan.feather-cloud.dev' })
  // Loopback GET + POST without Origin (CLI / sidecar)
  assert.equal(guard.isAllowedHost({ headers: { host: '127.0.0.1:4875' } }), true)
  assert.equal(guard.isAllowedOrigin({ headers: { host: '127.0.0.1:4875' } }), true)
  // DNS rebinding Host rejected even on GET
  assert.equal(guard.isAllowedHost({ headers: { host: 'evil.example:4875' } }), false)
  // Public origin behind Caddy allowed
  assert.equal(guard.isAllowedHost({ headers: { host: 'allan.feather-cloud.dev' } }), true)
  assert.equal(guard.isAllowedOrigin({ headers: { host: 'allan.feather-cloud.dev', origin: 'https://allan.feather-cloud.dev' } }), true)
  // Opaque sandbox Origin: null and cross-origin rejected on mutations & WS
  assert.equal(guard.isAllowedOrigin({ headers: { host: 'allan.feather-cloud.dev', origin: 'null' } }), false)
  assert.equal(guard.isAllowedOrigin({ headers: { host: '127.0.0.1:4875', origin: 'https://evil.example' } }), false)
  assert.equal(guard.allowUpgrade({ headers: { host: 'allan.feather-cloud.dev', origin: 'null' } }), false)
  assert.equal(guard.allowUpgrade({ headers: { host: 'allan.feather-cloud.dev', origin: 'https://allan.feather-cloud.dev' } }), true)
})

test('autopilot enforces maxIterations cap and truthful boot recovery (done vs stalled)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-v3-ap-'))
  try {
    const chatsState = createJsonState({
      file: path.join(tmp, 'chats.json'),
      defaultValue: { s1: { title: 'Run 1' }, s2: { title: 'Run 2' } },
      validate: isRecord,
    })
    let sent = 0
    const ap = createAutopilot({
      chatsState,
      delayMs: 10,
      maxIterations: 1,
      sendToChat: async () => { sent++; return { ok: true } },
    })
    ap.start('s1')
    ap.onTurnEnd('s1', 'working on step 1')
    await new Promise(r => setTimeout(r, 30))
    assert.equal(sent, 1)
    assert.equal(ap.getState('s1').iteration, 1)

    // Iteration 2 exceeds cap of 1 -> stops with blocked reason
    ap.onTurnEnd('s1', 'still working on step 2')
    await new Promise(r => setTimeout(r, 30))
    assert.equal(sent, 1)
    assert.equal(ap.getState('s1').enabled, false)
    assert.equal(ap.getState('s1').status, 'blocked')

    // Boot recovery: s1 enabled with DONE tail -> done; s2 enabled with normal tail -> stalled
    ap.start('s1')
    ap.start('s2')
    const recovered = ap.recoverOnBoot((id) => id === 's1' ? 'DONE: shipped it' : 'halfway through')
    assert.equal(recovered, 2)
    assert.equal(ap.getState('s1').status, 'done')
    assert.equal(ap.getState('s1').enabled, false)
    assert.equal(ap.getState('s2').status, 'stalled')
    assert.equal(ap.getState('s2').enabled, false)
    ap.closeAll()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('scheduler completes chat rule immediately on onSessionTurnEnd', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-v3-sched-'))
  try {
    const finished = []
    const sched = createScheduler({
      file: path.join(tmp, 'scheduler.json'),
      runsFile: path.join(tmp, 'runs.jsonl'),
      logsDir: path.join(tmp, 'logs'),
      runChatRule: async () => ({ sessionId: '11111111-1111-1111-1111-111111111111' }),
      onRunFinished: (rec) => finished.push(rec),
    })
    sched.upsertRule({
      id: 'chat-job',
      kind: 'chat',
      cwd: tmp,
      every: '1h',
      enabled: false,
      agent: 'claude',
      prompt: 'check status',
    })
    await sched.runNow('chat-job')
    assert.equal(sched.listRules()[0].runtime.running.ruleId, 'chat-job')
    sched.onSessionTurnEnd('11111111-1111-1111-1111-111111111111', 'All healthy')
    assert.equal(sched.listRules()[0].runtime.running, null)
    assert.equal(finished.length, 1)
    assert.equal(finished[0].outcome, 'done')
    assert.match(finished[0].detail, /All healthy/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('deleteChat archives without unlinking JSONL and rejects path-traversal id', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-v3-arch-'))
  const stateDir = path.join(root, '.state')
  const claudeDir = path.join(root, '.claude', 'projects', 'proj-a')
  fs.mkdirSync(claudeDir, { recursive: true })
  const sid = '22222222-2222-2222-2222-222222222222'
  const transcript = path.join(claudeDir, `${sid}.jsonl`)
  fs.writeFileSync(transcript, JSON.stringify({
    type: 'user', uuid: 'u1', cwd: root, timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'keep my transcript safe' },
  }) + '\n')

  const instance = createFeatherServer({
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '0',
    HOME: root,
    FEATHER_STATE_DIR: stateDir,
    FEATHER_PROJECTS_DIR: path.join(root, 'projects'),
    FEATHER_WIKI_DIR: path.join(root, 'wiki'),
    FEATHER_REAP_OWNED_ONLY: '1',
  })

  try {
    // Path traversal id rejected directly in createChat
    await assert.rejects(() => instance.services.chats.createChat({ id: '../../evil', agent: 'claude' }), /invalid chat id/)

    // Archiving hides from listSessions while keeping JSONL intact on disk
    assert.ok(instance.services.chats.listSessions({ limit: 20 }).some(s => s.id === sid))
    const del = instance.services.chats.deleteChat(sid)
    assert.equal(del.archived, true)
    assert.equal(fs.existsSync(transcript), true, 'JSONL transcript must NOT be unlinked on archive')
    assert.equal(instance.services.chats.listSessions({ limit: 20 }).some(s => s.id === sid), false)
  } finally {
    instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('launchInTmux, deliverToTmux, tmuxCapture, and sendTerminalKeys work on tmux 3.4 exact targets', async () => {
  const sid = `tmx${Date.now().toString(36).slice(-5)}0000`
  launchInTmux(sid, 'cat', '/tmp')
  try {
    assert.equal(tmuxIsActive(sid), true)
    await new Promise(r => setTimeout(r, 300))
    const res = await deliverToTmux(sid, 'hello-exact-pane')
    assert.equal(res.submitted, true)
    const screen = tmuxCapture(sid) || ''
    assert.match(screen, /hello-exact-pane/)
    sendTerminalKeys(sid, ['Enter'])
  } finally {
    killTmux(sid)
    assert.equal(tmuxIsActive(sid), false)
  }
})

// The terminal tab's select view copies from this text. A phone-width pane wraps long lines, so a URL
// copied from it must come back as one line, and lines already scrolled off the screen must be included.
test('tmuxCaptureText returns scrolled-off history with wrapped lines joined', async () => {
  const sid = `tmc${Date.now().toString(36).slice(-5)}0000`
  const url = 'https://example.com/' + 'x'.repeat(150)
  launchInTmux(sid, `for i in $(seq 1 60); do echo row-$i; done; echo ${url}; sleep 30`, '/tmp')
  try {
    let text = ''
    for (let i = 0; i < 30 && !text.includes('row-60'); i++) {
      await new Promise(r => setTimeout(r, 100))
      text = tmuxCaptureText(sid, 2000)
    }
    assert.match(text, /^row-1$/m)
    assert.doesNotMatch(tmuxCapture(sid) || '', /^row-1$/m)
    assert.ok(text.split('\n').includes(url), 'wrapped URL should come back as one line')
    assert.doesNotMatch(text, /[ \t]+$/m)
  } finally {
    killTmux(sid)
  }
})

test('isAgyReadyInTranscript detects FEATHER_READY handshake completion', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-v3-agyready-'))
  try {
    const f = path.join(root, 'transcript_full.jsonl')
    fs.writeFileSync(f, JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '[Feather session instructions]' }) + '\n')
    assert.equal(isAgyReadyInTranscript(f), false)
    fs.appendFileSync(f, JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'FEATHER_READY' }) + '\n')
    assert.equal(isAgyReadyInTranscript(f), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
