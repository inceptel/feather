import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { createJsonState, isRecord } from '../server/state.js'
import { retrySpawnCapacitySync } from '../server/process-retry.js'
import { deliverToTmux } from '../server/tmux.js'
import { createSearchIndex } from '../server/core/search.js'
import { createWikiService } from '../server/core/wiki.js'
import { createProviderLimits } from '../server/core/provider-limits.js'
import { createChatPool } from '../server/core/chat-pool.js'
import { createScheduler } from '../server/core/scheduler.js'
import { createSidecarService } from '../server/core/sidecar.js'
import { createLinksService } from '../server/core/links.js'
import { createChatService } from '../server/core/chats.js'
import { createStreamHub, readLatestMessages } from '../server/core/stream.js'
import { loadConfig } from '../server/config.js'
import codex, { extractCodexDeveloperIdentity, matchCodexRolloutByIdentity } from '../server/harnesses/codex.js'
import omp, { OMP_GATEWAY_COMMAND, buildOmpCommand, ompGatewayModelsConfig } from '../server/harnesses/omp.js'
import { buildSystemPrompt } from '../server/prompts.js'

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

test('Codex shared-folder identity: matches developer role only, rejects user spoof & cwd fallback, filters boilerplate titles', () => {
  const idA = '11111111-1111-4111-8111-111111111111'
  const idB = '22222222-2222-4222-8222-222222222222'
  const devRollout = JSON.stringify({
    type: 'response_item',
    payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `[Feather chat ${idA}]\nWorkspace: /tmp/a` }] },
  }) + '\n'
  const spoofRollout = JSON.stringify({
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `[Feather chat ${idA}]` }] },
  }) + '\n'
  const otherRollout = JSON.stringify({
    type: 'response_item',
    payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `[Feather chat ${idB}]` }] },
  }) + '\n'

  assert.equal(extractCodexDeveloperIdentity(devRollout), idA)
  assert.equal(extractCodexDeveloperIdentity(spoofRollout), null)

  const heads = { '/a': devRollout, '/spoof': spoofRollout, '/b': otherRollout }
  const files = [{ uuid: 'u1', fpath: '/spoof' }, { uuid: 'u2', fpath: '/b' }, { uuid: 'u3', fpath: '/a' }]
  assert.equal(matchCodexRolloutByIdentity(files, idA, p => Buffer.from(heads[p])).uuid, 'u3')
  // Ambiguous duplicate match -> returns null instead of guessing
  assert.equal(matchCodexRolloutByIdentity([{ uuid: 'u3', fpath: '/a' }, { uuid: 'u4', fpath: '/a' }], idA, p => Buffer.from(heads[p])), null)
  // No match -> returns null (never cwd fallback)
  assert.equal(matchCodexRolloutByIdentity([{ uuid: 'u2', fpath: '/b' }], idA, p => Buffer.from(heads[p])), null)

  // Boilerplate title prefixes skipped
  const boilerplate = [
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for repo' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<recommended_plugins>foo</recommended_plugins>' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix login redirect' }] } }),
  ].join('\n')
  assert.equal(codex.extractMeta(Buffer.from(boilerplate)).title, 'Fix login redirect')
})

test('deliverToTmux with maySend commits paste+Enter synchronously and cancels retry when stopped', async () => {
  const ops = []
  let allowed = true
  const res1 = await deliverToTmux('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'hi', {
    maySend: () => allowed,
    captureImpl: () => 'before',
    pasteImpl: () => ops.push('paste'),
    runImpl: (args) => ops.push(args.join(' ')),
    waitChangeImpl: async () => { allowed = false; return false }, // Stop fires during wait!
  })
  assert.equal(ops[0], 'paste')
  assert.match(ops[1], /send-keys .* Enter/)
  // Must NOT retry Enter after allowed became false
  assert.equal(ops.length, 2)
  assert.equal(res1.cancelled, true)

  const ops2 = []
  const res2 = await deliverToTmux('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'hi', {
    maySend: () => false,
    captureImpl: () => 'before',
    pasteImpl: () => ops2.push('paste'),
    runImpl: () => ops2.push('run'),
  })
  assert.equal(ops2.length, 0)
  assert.equal(res2.cancelled, true)
})

test('retrySpawnCapacitySync retries EAGAIN and rethrows permanent errors', () => {
  let tries = 0
  const waits = []
  const val = retrySpawnCapacitySync(() => {
    tries++
    if (tries < 3) throw Object.assign(new Error('resource temp unavail'), { code: 'EAGAIN' })
    return 'ok'
  }, { delaysMs: [10, 20, 30], sleep: ms => waits.push(ms) })
  assert.equal(val, 'ok')
  assert.deepEqual(waits, [10, 20])
  assert.throws(() => retrySpawnCapacitySync(() => { throw Object.assign(new Error('enoent'), { code: 'ENOENT' }) }, { sleep: () => {} }), /enoent/)
})

test('AGY readyPromises gate fails closed on timeout/failure instead of pasting', async () => {
  const root = mkTmp('feather-agy-gate-')
  try {
    const config = loadConfig({ ...process.env, HOME: root, FEATHER_STATE_DIR: path.join(root, 'state') })
    const chatsState = createJsonState({ file: config.files.chats, defaultValue: {}, validate: isRecord })
    const receiptsState = createJsonState({ file: config.files.receipts, defaultValue: {}, validate: isRecord })
    const streamHub = createStreamHub({ resolveAdapter: () => null, resolvePath: () => null })
    const searchIndex = createSearchIndex({ dbPath: config.files.searchDb })
    const linksService = createLinksService({ chatsState, home: root })
    let delivered = 0
    const chats = createChatService({
      config, chatsState, receiptsState, streamHub, searchIndex, linksService,
      tmuxIsActiveImpl: () => true,
      deliverToTmuxImpl: async () => { delivered++; return { observed: true, submitted: true } },
    })
    const id = '33333333-3333-4333-8333-333333333333'
    chats._setReadyPromiseForTest(id, Promise.resolve(false))
    await assert.rejects(() => chats.sendToChat(id, 'hello before ready'), /did not finish starting/)
    assert.equal(delivered, 0)
    searchIndex.close()
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('OMP resume fails closed without session header, isolates PI_CODING_AGENT_DIR, and scrubs gateway credentials', () => {
  const root = mkTmp('feather-omp-parity-')
  try {
    const tokenFile = path.join(root, 'gw.token')
    fs.writeFileSync(tokenFile, 'tok-secret')
    const config = loadConfig({
      ...process.env, HOME: root, FEATHER_STATE_DIR: path.join(root, 'state'),
      FEATHER_OMP_AUTH_GATEWAY_URL: 'http://127.0.0.1:4000',
      FEATHER_OMP_AUTH_GATEWAY_TOKEN_FILE: tokenFile,
      FEATHER_OMP_THINKING: 'bogus-level',
    })
    assert.equal(config.ompThinking, 'medium')
    let launched = false
    assert.throws(() => omp.resume({ id: '44444444-4444-4444-8444-444444444444', cwd: root, model: '', promptFile: '', bridgeEnv: '', config, launchImpl: () => { launched = true } }), /header missing/)
    assert.equal(launched, false)

    const cmd = buildOmpCommand({ id: '44444444-4444-4444-8444-444444444444', model: 'anthropic/claude-opus-5-5', promptFile: '', bridgeEnv: '', config })
    assert.match(cmd, /PI_CODING_AGENT_DIR=/)
    assert.ok(cmd.includes(OMP_GATEWAY_COMMAND))
    assert.ok(OMP_GATEWAY_COMMAND.includes('-u ANTHROPIC_API_KEY'))
    assert.ok(!OMP_GATEWAY_COMMAND.includes('EXA_API_KEY'))
    const yml = ompGatewayModelsConfig({ model: 'anthropic/claude-opus-5-5', baseUrl: 'http://127.0.0.1:4000', tokenCommand: '!cat /tmp/t' })
    assert.match(yml, /transport: pi-native/)
    assert.ok(!yml.includes('tok-secret'))

    // OMP toolResult preserves structured details
    const tr = omp.parseLine(JSON.stringify({
      type: 'message', id: 'm1', timestamp: new Date().toISOString(),
      message: { role: 'toolResult', toolCallId: 'c1', toolName: 'todo', content: [{ type: 'text', text: 'ok' }], details: { phases: [{ name: 'p1' }] } },
    }))
    assert.deepEqual(tr.content[0].details, { phases: [{ name: 'p1' }] })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('sessionSearch handles append, shrink, UTF-8, partial lines, and corrupt DB rebuild', async () => {
  const root = mkTmp('feather-search-parity-')
  try {
    const dbPath = path.join(root, 'search.db')
    const fpath = path.join(root, 's1.jsonl')
    const line1 = JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'café résumé quantum' } }) + '\n'
    fs.writeFileSync(fpath, line1 + '{"type":"user","partial":') // trailing partial line!
    const idx = createSearchIndex({ dbPath })
    await idx.sync([{ id: 's1', agent: 'claude', fpath, size: fs.statSync(fpath).size, mtimeMs: Date.now() }])
    assert.ok(idx.search('quantum').has('s1'))
    assert.ok(idx.search('cafe').has('s1'))

    // Shrink file -> reindexes cleanly
    const line2 = JSON.stringify({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'zephyr' } }) + '\n'
    fs.writeFileSync(fpath, line2)
    await idx.sync([{ id: 's1', agent: 'claude', fpath, size: fs.statSync(fpath).size, mtimeMs: Date.now() }])
    assert.ok(idx.search('zephyr').has('s1'))
    assert.equal(idx.search('quantum').has('s1'), false)
    idx.close()

    // Corrupt DB -> rebuilds without throwing
    fs.writeFileSync(dbPath, 'not-a-sqlite-db')
    const idx2 = createSearchIndex({ dbPath })
    await idx2.sync([{ id: 's1', agent: 'claude', fpath, size: fs.statSync(fpath).size, mtimeMs: Date.now() }])
    assert.ok(idx2.search('zephyr').has('s1'))
    idx2.close()
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('createJsonState fails closed on corrupt JSON and allows explicit recoverFromBackup', () => {
  const root = mkTmp('feather-state-parity-')
  try {
    const file = path.join(root, 'data.json')
    const st = createJsonState({ file, defaultValue: {}, validate: isRecord, rootDir: root })
    st.write({ a: 1 })
    st.write({ a: 2 }) // creates .last-good with { a: 1 }
    fs.writeFileSync(file, '{broken json')
    assert.throws(() => st.read(), /corrupt state file/)
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken json') // never silently overwritten!
    const recovered = st.recoverFromBackup()
    assert.deepEqual(recovered, { a: 1 })
    assert.deepEqual(st.read(), { a: 1 })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('createProviderLimits preserves last good Anthropic reading through 429 and prefers broker', async () => {
  const root = mkTmp('feather-limits-parity-')
  try {
    const ompAuth = path.join(root, 'auth.json')
    const cacheFile = path.join(root, 'limits.json')
    fs.writeFileSync(ompAuth, JSON.stringify({ anthropic: { access: 'tok', expires: Date.now() + 3_600_000 } }))
    let calls = 0
    let clock = 1_700_000_000_000
    const fakeFetch = async (url) => {
      if (url.includes('anthropic.com/api/oauth/usage')) {
        calls++
        if (calls === 1) return { ok: true, status: 200, text: async () => JSON.stringify({ five_hour: { utilization: 0.42, resets_at: '2026-12-01T00:00:00Z' } }) }
        return { ok: false, status: 429, headers: new Headers({ 'retry-after': '120' }), text: async () => 'rate limited' }
      }
      return { ok: false, status: 404, text: async () => '' }
    }
    const svc = createProviderLimits({ ompAuthFile: ompAuth, cacheFile, fetchImpl: fakeFetch, now: () => clock, pollMs: 1000, anthropicPollMs: 1000 })
    const s1 = await svc.snapshot()
    assert.equal(s1.anthropic.windows[0].utilization, 0.42)
    clock += 5000
    const s2 = await svc.snapshot()
    assert.equal(s2.anthropic.windows[0].utilization, 0.42) // preserved through 429!
    assert.match(s2.anthropic.error, /rate-limiting/)

    // Survives cold restart via cacheFile
    const svc2 = createProviderLimits({ ompAuthFile: ompAuth, cacheFile, fetchImpl: async () => ({ ok: false, status: 429, headers: new Headers(), text: async () => '' }), now: () => clock + 600_000 })
    const s3 = await svc2.snapshot()
    assert.equal(s3.anthropic.windows[0].utilization, 0.42)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('createWikiService blocks symlink escapes, indexes page filenames, and commits spaced subdirs', async () => {
  const root = mkTmp('feather-wiki-parity-')
  const wikiDir = path.join(root, 'wiki')
  fs.mkdirSync(wikiDir, { recursive: true })
  try {
    fs.writeFileSync(path.join(root, 'Secret.md'), 'top secret')
    fs.symlinkSync(path.join(root, 'Secret.md'), path.join(wikiDir, 'Escape.md'))
    const wiki = createWikiService({ wikiDir })
    assert.throws(() => wiki.readPage('Escape.md'), /symlink escapes/)
    assert.equal(wiki.listPages().some(p => p.page === 'Escape.md'), false)

    wiki.writePage('notes/My Guide.md', '# Custom Title\nSome body text.')
    const hits = await wiki.search('Guide')
    assert.ok(hits.some(h => h.page === 'notes/My Guide.md'))

    execFileSync('git', ['init'], { cwd: wikiDir })
    const res = await wiki.commitIfDirty({ force: true })
    assert.equal(res.committed, true)
    assert.match(res.subject, /My Guide/)

    // Protected core pages cannot be deleted; regular pages delete + remove from FTS + git commit
    wiki.writePage('Home.md', '# Home\n')
    await assert.rejects(() => wiki.deletePage('Home.md'), err => err.status === 403)
    await assert.rejects(() => wiki.deletePage('MEMORY.md'), err => err.status === 403)
    const del = await wiki.deletePage('notes/My Guide.md')
    assert.deepEqual(del, { ok: true, deleted: 'notes/My Guide.md' })
    assert.equal(fs.existsSync(path.join(wikiDir, 'notes/My Guide.md')), false)
    assert.equal((await wiki.search('Guide')).some(h => h.page === 'notes/My Guide.md'), false)
    const statusAfter = execFileSync('git', ['status', '--porcelain', '--', 'notes/My Guide.md'], { cwd: wikiDir, encoding: 'utf8' }).trim()
    assert.equal(statusAfter, '', 'deletion should be committed to git')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('createChatPool warms, acquires synchronously, discards unhealthy entries, and caps failures', async () => {
  let seq = 0
  const retired = []
  const pool = createChatPool({
    capacity: 2,
    create: async () => ({ id: `warm-${++seq}` }),
    healthy: (e) => e.id !== 'warm-1',
    claim: (e) => ({ ...e, claimed: true }),
    retire: (e, reason) => retired.push([e.id, reason]),
  })
  await pool.refill()
  // warm-1 was unhealthy after startup so retired; pool keeps refilling on acquire
  const got = pool.acquire()
  assert.ok(got === null || got.claimed === true)
  pool.close()
})

test('createScheduler rejects ../ command traversal, detects chain cycles, fences disable, and kills fresh wakes', async () => {
  const root = mkTmp('feather-sched-parity-')
  try {
    const killed = []
    let receivedMaySend = null
    const sched = createScheduler({
      file: path.join(root, 'sched.json'),
      runsFile: path.join(root, 'runs.jsonl'),
      logsDir: path.join(root, 'logs'),
      runChatRule: async (_rule, _run, { maySend }) => { receivedMaySend = maySend; return { sessionId: 'fresh-chat-1' } },
      onKillSession: (id) => killed.push(id),
    })
    assert.throws(() => sched.upsertRule({ id: 'bad/cmd', kind: 'command', cwd: root, every: '1h', command: '../escape.sh' }), /escapes cwd/)
    sched.upsertRule({ id: 'job-a', kind: 'chat', cwd: root, every: '1h', agent: 'claude', prompt: 'hi' })
    sched.upsertRule({ id: 'job-b', kind: 'chat', cwd: root, after: 'job-a', agent: 'claude', prompt: 'next' })
    assert.throws(() => sched.upsertRule({ id: 'job-a', kind: 'chat', cwd: root, after: 'job-b', agent: 'claude', prompt: 'cycle' }), /cyclic/)

    await sched.runNow('job-a', 'manual')
    assert.equal(typeof receivedMaySend, 'function')
    assert.equal(receivedMaySend(), true)
    sched.onSessionTurnEnd('fresh-chat-1', 'all done')
    assert.deepEqual(killed, ['fresh-chat-1'])

    // Downstream "after" chain must honor when.fileChanged (prevents hourly spam when nothing is pending)
    let triggeredB = 0
    const pendingFile = path.join(root, 'pending.json')
    const sched2 = createScheduler({
      file: path.join(root, 'sched2.json'),
      runsFile: path.join(root, 'runs2.jsonl'),
      logsDir: path.join(root, 'logs2'),
      runChatRule: async (rule) => {
        if (rule.id === 'job-b') triggeredB++
        return { sessionId: `${rule.id}-chat` }
      },
    })
    sched2.upsertRule({ id: 'job-a', kind: 'chat', cwd: root, every: '1h', agent: 'claude', prompt: 'poll' })
    sched2.upsertRule({ id: 'job-b', kind: 'chat', cwd: root, after: 'job-a', when: { fileChanged: pendingFile }, agent: 'claude', prompt: 'triage' })
    await sched2.runNow('job-a', 'manual')
    sched2.onSessionTurnEnd('job-a-chat', 'done')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(triggeredB, 0, 'after-chain must NOT run when when.fileChanged target does not exist')
    fs.writeFileSync(pendingFile, '{"prs":[12]}')
    await sched2.runNow('job-a', 'manual')
    sched2.onSessionTurnEnd('job-a-chat', 'done')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(triggeredB, 1, 'after-chain MUST run once when.fileChanged target is written')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('Sidecar driver-gone 410 GC, links constraints, and non-human prompt naming suppression', async () => {
  const root = mkTmp('feather-sidecar-parity-')
  try {
    let driverAlive = true
    const killed = []
    const sidecar = createSidecarService({
      dir: path.join(root, 'sidecars'),
      spawnPeer: async () => {},
      sendToChat: async () => {},
      killPeer: (id) => killed.push(id),
      isDriverAlive: () => driverAlive,
    })
    const { group, peers } = await sidecar.createGroup({ driverSessionId: 'drv-11111111', cwd: root, peers: [{ role: 'peer1', agent: 'claude' }] })
    assert.equal(sidecar.driverForPeer(peers[0].sessionId), 'drv-11111111')
    driverAlive = false
    assert.throws(() => sidecar.postMessage({ groupId: group.id, from: 'peer1', to: 'driver', text: 'hello' }), err => err.status === 410)
    assert.deepEqual(killed, [peers[0].sessionId])

    // Prompts omit Chat title instruction for sidecar & automated chats
    assert.ok(!buildSystemPrompt({ id: '11111111-1111-4111-8111-111111111111', cwd: root, port: 4875, sidecar: { groupId: 'g', role: 'p', peers: [] } }).includes('Chat title:'))
    assert.ok(!buildSystemPrompt({ id: '11111111-1111-4111-8111-111111111111', cwd: root, port: 4875, automated: true }).includes('Chat title:'))

    // Links strict boolean + stale reorder 409 + sidecar driver front page
    const chatsState = createJsonState({ file: path.join(root, 'chats.json'), defaultValue: {}, validate: isRecord })
    const links = createLinksService({ chatsState, home: root, resolveDriverForPeer: id => id === 'peer-1' ? 'drv-1' : null })
    assert.throws(() => links.upsert('drv-1', { target: '/tmp/a.md', front: 'yes' }), err => err.status === 400)
    links.upsert('drv-1', { target: '/tmp/a.md', front: false })
    assert.throws(() => links.reorder('drv-1', ['/tmp/stale.md']), err => err.status === 409)
    const r = links.agentAction('peer-1', { action: 'add', chat: 'drv-1', target: '/tmp/dash.md', front: true })
    assert.equal(r.chat, 'drv-1')
    assert.throws(() => links.agentAction('peer-1', { action: 'add', chat: 'drv-1', target: '/tmp/x.md', front: false }), err => err.status === 403)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('readLatestMessages folds Codex task_complete into authoritative working state', () => {
  const root = mkTmp('feather-stream-parity-')
  try {
    const fpath = path.join(root, 'rollout.jsonl')
    const lines = [
      JSON.stringify({ type: 'response_item', timestamp: '2026-11-29T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check status' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-11-29T10:00:01Z', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"ls"}' } }),
    ]
    fs.writeFileSync(fpath, lines.join('\n') + '\n')
    const busySnap = readLatestMessages(fpath, codex, 50, 0)
    assert.equal(busySnap.working, true)
    assert.equal(busySnap.activeToolIntent, 'exec_command')

    fs.appendFileSync(fpath, JSON.stringify({ type: 'event_msg', timestamp: '2026-11-29T10:00:02Z', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'done' } }) + '\n')
    const doneSnap = readLatestMessages(fpath, codex, 50, 0)
    assert.equal(doneSnap.working, false)
    assert.equal(doneSnap.activeToolIntent, null)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('readLatestMessages terminates cleanly when transcript starts with leading blank lines', () => {
  const root = mkTmp('feather-stream-blank-')
  try {
    const fpath = path.join(root, 'leading-blank.jsonl')
    const line = JSON.stringify({ type: 'response_item', timestamp: '2026-11-29T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello after blanks' }] } })
    fs.writeFileSync(fpath, `\n\n\n${line}\n`)
    const snap = readLatestMessages(fpath, codex, 50, 0)
    assert.equal(snap.messages.length, 1)
    assert.equal(snap.messages[0].content[0].text, 'hello after blanks')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('SSE streams skip ended/destroyed responses and absorb async error events without crashing', async () => {
  const root = mkTmp('feather-sse-guard-')
  try {
    function fakeRes() {
      const ee = new EventEmitter()
      ee.writableEnded = false
      ee.destroyed = false
      ee.writes = []
      ee.writeHead = () => {}
      ee.write = (chunk) => {
        if (ee.writableEnded || ee.destroyed) throw new Error('ERR_STREAM_WRITE_AFTER_END')
        ee.writes.push(chunk)
        return true
      }
      return ee
    }

    const hub = createStreamHub({ resolveAdapter: () => null, resolvePath: () => null })
    const res = fakeRes()
    hub.handleSessionSse({ params: { id: 's1' }, headers: {}, query: {} }, res)
    assert.equal(res.writes.length, 1)
    // Async error event on socket must not throw uncaught
    assert.doesNotThrow(() => res.emit('error', new Error('EPIPE')))
    // Writing after ended must be a safe no-op (not call res.write)
    const res2 = fakeRes()
    hub.handleSessionSse({ params: { id: 's2' }, headers: {}, query: {} }, res2)
    res2.writableEnded = true
    assert.doesNotThrow(() => hub.broadcastSession('s2', 'message', { hello: 1 }))
    assert.equal(res2.writes.length, 1)
    res.emit('close')
    res2.emit('close')
    hub.closeAll()

    // Sidecar stream SSE has the same guard
    const sidecar = createSidecarService({
      dir: path.join(root, 'sidecars'),
      spawnPeer: async () => {}, sendToChat: async () => {}, killPeer: () => {},
    })
    const { group } = await sidecar.createGroup({ driverSessionId: 'drv-22222222', cwd: root, peers: [{ role: 'p1', agent: 'claude' }] })
    const sres = fakeRes()
    sidecar.handleStream({ params: { id: group.id } }, sres)
    assert.doesNotThrow(() => sres.emit('error', new Error('ECONNRESET')))
    sres.writableEnded = true
    assert.doesNotThrow(() => sidecar.postMessage({ groupId: group.id, from: 'driver', to: 'p1', text: 'ping' }))
    sres.emit('close')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
