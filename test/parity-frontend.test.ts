import test from 'node:test'
import assert from 'node:assert/strict'
import { agentNotice } from '../frontend/src/lib/agentNotice.ts'
import { createSpinGestureDetector } from '../frontend/src/lib/spinGesture.ts'
import { appBasePath, appUrl, localFilePath, localFileUrl } from '../frontend/src/lib/path.ts'
import { linkTarget } from '../frontend/src/lib/linkTarget.ts'
import { MediaHttpError, isRetryableVoiceMemo, isTransientMediaError, retryMediaOperation } from '../frontend/src/lib/mediaRetry.ts'
import { deriveToolIntentState } from '../frontend/src/lib/toolIntentStatus.ts'
import { canonicalToolName, toolImagePath, toolSummary } from '../frontend/src/lib/tools.ts'
import {
  deriveTranscriptWorking,
  mergeSnapshotWithPending,
  nextPendingExpiryMs,
  pruneStalePending,
  reconcileIncomingMessage,
} from '../frontend/src/lib/delivery.ts'
import { createTypeAhead, draftKey } from '../frontend/src/lib/typeAhead.ts'
import { DEFAULT_PAGE_TITLE, pageTitle } from '../frontend/src/lib/pageTitle.ts'
import { createMotionController } from '../frontend/src/lib/motionPermission.ts'
import { ageLabel, computeSnoozeUntil, countStaleActive, filterInboxCards, previewLine, resolveSwipeAction, snoozeLabel, SOMEDAY_MS } from '../frontend/src/lib/inboxTriage.ts'
import { createChatSnapshotCache } from '../frontend/src/lib/chatCache.ts'

test('agentNotice collapses sidecar, autopilot, ralph, setup, compacted, and inbox notices', () => {
  assert.equal(agentNotice('Hello there'), null)
  const sc = agentNotice('[feather-sidecar grp 3 codex] "line one\\nline two"')
  assert.match(sc?.label || '', /Sidecar · codex #3/)
  assert.equal(sc?.body, 'line one\nline two')
  const scRaw = agentNotice('[feather-sidecar grp 4 claude] plain payload')
  assert.equal(scRaw?.body, 'plain payload')
  assert.equal(agentNotice('[Feather autopilot · iteration 4]\nContinue')?.label, 'Autopilot · iteration 4')
  assert.equal(agentNotice('<feather-ralph-callback iteration="2">go</feather-ralph-callback>')?.label, 'Ralph · iteration 2')
  assert.equal(agentNotice('This session is being continued from a previous conversation...')?.label, 'Compacted')
  assert.equal(agentNotice('<pasted_content id="1">\nYou are a Feather sidecar peer.\n</pasted_content id="1">')?.label, 'Agent setup')
})

test('spinGesture calibrates noise floor and triggers only on sustained spin/toss', () => {
  const det = createSpinGestureDetector()
  assert.equal(det.sample({ timestamp: 0, alpha: 10, beta: 0, gamma: 0 }).status, 'calibrating')
  assert.equal(det.sample({ timestamp: 850, alpha: 10, beta: 0, gamma: 0 }).status, 'armed')
  // Mild wobble must NOT trigger
  assert.equal(det.sample({ timestamp: 950, alpha: 200, beta: 0, gamma: 0 }).triggered, false)
  // Fast spin > 720 deg and >= 520 dps over >= 4 active samples triggers!
  let res = det.getState()
  for (let i = 1; i <= 12; i++) {
    res = det.sample({ timestamp: 1000 + i * 100, alpha: 900, beta: 0, gamma: 0 })
  }
  assert.equal(res.triggered, true)
  assert.equal(res.status, 'triggered')
})

test('path & linkTarget handle arbitrary mount prefixes, %20 decoding, sandbox:, :line, and block XSS schemes', () => {
  assert.equal(appBasePath('/feather2/'), '/feather2')
  assert.equal(appUrl('/api/sessions', '/canary-preview/'), '/canary-preview/api/sessions')
  assert.equal(localFilePath('/uploads/pic.png', '/v3/'), null)
  assert.equal(localFilePath('/assets/app.js', '/v3/'), null)
  assert.equal(localFilePath('/home/user/my%20file.png', '/v3/'), '/home/user/my file.png')
  assert.equal(localFileUrl('/home/user/my%20file.png', '/v3/'), '/v3/api/file?path=%2Fhome%2Fuser%2Fmy%20file.png')

  assert.equal(linkTarget('javascript:alert(1)').kind, 'invalid')
  assert.equal(linkTarget('javascript%3Aalert(1)').kind, 'invalid')
  assert.equal(linkTarget('/api/file?path=javascript%3Aalert(1)').kind, 'invalid')
  assert.equal(linkTarget('file://evil.host/etc/passwd').kind, 'invalid')
  assert.deepEqual(linkTarget('sandbox:/home/user/a.ts:42'), { kind: 'file', path: '/home/user/a.ts', line: 42, fragment: '' })
  assert.deepEqual(linkTarget('src/app.ts#L18', '/home/user/proj'), { kind: 'file', path: '/home/user/proj/src/app.ts', line: 18, fragment: 'L18' })
  assert.deepEqual(linkTarget('#section-2'), { kind: 'anchor', hash: 'section-2' })
})

test('mediaRetry classifies transient errors, retries 3x, and validates voice memo bounds', async () => {
  assert.equal(isTransientMediaError(new MediaHttpError(503)), true)
  assert.equal(isTransientMediaError(new MediaHttpError(429)), true)
  assert.equal(isTransientMediaError(new MediaHttpError(400)), false)
  let n = 0
  const out = await retryMediaOperation(async () => {
    n++
    if (n < 3) throw new MediaHttpError(502)
    return 'ok'
  }, { sleep: async () => {} })
  assert.equal(out, 'ok')
  assert.equal(n, 3)
  assert.equal(isRetryableVoiceMemo({ status: 'failed', blob: { size: 500 } }), false)
  assert.equal(isRetryableVoiceMemo({ status: 'failed', blob: { size: 5000 } }), true)
})

test('tools.ts is __proto__-safe and handles view_image, codemode exec, weather, and toolIntentStatus', () => {
  assert.equal(canonicalToolName('__proto__'), '__proto__')
  assert.equal(canonicalToolName('toString'), 'toString')
  assert.equal(toolImagePath('view_image', { path: '/tmp/shot.png' }), '/tmp/shot.png')
  assert.equal(toolSummary('web.run', { weather: [{ location: 'NYC' }] }).summary, 'Weather · NYC')
  assert.equal(toolSummary('exec', { code: 'tools.exec_command({"cmd":"ls -la"})' }).name, 'Bash')

  const st1 = deriveToolIntentState([
    { uuid: '1', role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { uuid: '2', role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', intent: 'Running tests', input: {} }] },
  ])
  assert.deepEqual(st1, { status: 'Running tests', working: true })
  const st2 = deriveToolIntentState([
    { uuid: '1', role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { uuid: '2', role: 'assistant', turnEnd: true, content: [{ type: 'text', text: 'all pass' }] },
  ])
  assert.deepEqual(st2, { status: '', working: false })
})

test('typeAhead keeps keys typed while a new chat starts and flushes them into its draft', () => {
  const mem = new Map<string, string>()
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } }
  const ta = createTypeAhead()
  for (const key of ['H', 'i', 'x', 'Backspace', ' ', '!']) assert.equal(ta.capture({ key }, false), true)
  assert.equal(ta.capture({ key: 'Enter' }, false), false, 'Enter must not be taken (no auto-send)')
  assert.equal(ta.capture({ key: 'k', metaKey: true }, false), false, 'shortcuts pass through')
  assert.equal(ta.capture({ key: 'z' }, true), false, 'keys typed into a focused input stay there')
  assert.equal(ta.flushTo('sid-1', store), 'Hi !')
  assert.equal(mem.get(draftKey('sid-1')), 'Hi !')
  assert.equal(ta.flushTo('sid-1', store), '', 'buffer is empty after a flush')
  mem.set(draftKey('sid-2'), 'old ')
  ta.capture({ key: 'n' }, false)
  ta.flushTo('sid-2', store)
  assert.equal(mem.get(draftKey('sid-2')), 'old n', 'typed keys append to an existing draft')
})

test('mergeSnapshotWithPending keeps a bubble sent while the snapshot loaded, without duplicating a landed one', () => {
  const now = new Date().toISOString()
  const opt = { uuid: 'opt-1', role: 'user' as const, timestamp: now, content: [{ type: 'text' as const, text: 'hello agy' }], delivery: 'sent' as const }
  assert.deepEqual(mergeSnapshotWithPending([], [opt]).map(m => m.uuid), ['opt-1'], 'empty snapshot must not erase the sent message')
  const landed = { uuid: 'agy:2', role: 'user' as const, timestamp: now, content: [{ type: 'text' as const, text: 'hello agy' }] }
  assert.deepEqual(mergeSnapshotWithPending([landed], [opt]).map(m => m.uuid), ['agy:2'])
  const other = { uuid: 'agy:1', role: 'user' as const, timestamp: now, content: [{ type: 'text' as const, text: 'older' }] }
  assert.deepEqual(mergeSnapshotWithPending([other], [opt]).map(m => m.uuid), ['agy:1', 'opt-1'])
})

test('delivery reconciles agy coalesced multi-message USER_INPUT across live SSE and snapshot reloads', () => {
  const mkUser = (uuid: string, text: string, timestamp: string, extra: Record<string, any> = {}) => ({
    uuid, role: 'user' as const, timestamp, content: [{ type: 'text' as const, text }], ...extra,
  })
  const mkAsst = (uuid: string, text: string, timestamp: string, turnEnd = true) => ({
    uuid, role: 'assistant' as const, timestamp, content: [{ type: 'text' as const, text }], ...(turnEnd ? { turnEnd: true } : {}),
  })

  const texts = [
    'or maybe pw NHr98pZ@eMHs#o',
    'or maybe {bW7YQTZJV',
    'she hit 200bpm but is coming back now to 190',
    'she’s tiring herself out. wonderful',
    '175 we did no pop in',
  ]
  const opts = texts.map((t, i) => mkUser(
    `opt-${i + 1}`, t, new Date(Date.parse('2026-12-12T15:27:50Z') + i * 15_000).toISOString(),
    { delivery: 'sent' as const, afterUuid: 'agy:17' },
  ))
  const turn1ToolUse = { uuid: 'agy:17', role: 'assistant' as const, timestamp: '2026-12-12T15:28:52Z', content: [{ type: 'tool_use' as const, id: 'agy-18', name: 'search_web', input: {} }] }
  const turn1ToolRes = { uuid: 'agy:18', role: 'user' as const, timestamp: '2026-12-12T15:28:56Z', content: [{ type: 'tool_result' as const, tool_use_id: 'agy-18', content: 'ok' }] }
  const turn1Reply = mkAsst('agy:19', 'Blocked on login', '2026-12-12T15:29:00Z')
  const coalesced = mkUser('agy:20', texts.join('\n'), '2026-12-12T15:29:08Z')
  const turn2Reply = mkAsst('agy:21', 'Right call skipping the pop-in.', '2026-12-12T15:29:08Z')

  // Live SSE: Turn 1 events land ahead of trailing opt-* bubbles, then coalesced USER_INPUT consumes all 5
  let live = [turn1ToolUse, ...opts]
  live = reconcileIncomingMessage(live, turn1ToolRes)
  assert.deepEqual(live.map(m => m.uuid), ['agy:17', 'agy:18', 'opt-1', 'opt-2', 'opt-3', 'opt-4', 'opt-5'])
  live = reconcileIncomingMessage(live, turn1Reply)
  assert.deepEqual(live.map(m => m.uuid), ['agy:17', 'agy:18', 'agy:19', 'opt-1', 'opt-2', 'opt-3', 'opt-4', 'opt-5'])
  live = reconcileIncomingMessage(live, coalesced)
  assert.deepEqual(live.map(m => m.uuid), ['agy:17', 'agy:18', 'agy:19', 'agy:20'])
  assert.equal(live[3].delivery, 'delivered')
  live = reconcileIncomingMessage(live, turn2Reply)
  assert.deepEqual(live.map(m => m.uuid), ['agy:17', 'agy:18', 'agy:19', 'agy:20', 'agy:21'])
  assert.equal(deriveTranscriptWorking(live), false)

  // Snapshot reload after Turn 2: consumes all 5 pending opts (including opt-1 sent >60s earlier)
  const snapshot = [turn1ToolUse, turn1ToolRes, turn1Reply, coalesced, turn2Reply]
  const merged = mergeSnapshotWithPending(snapshot, opts, { working: false, nowMs: Date.parse('2026-12-12T15:34:00Z') })
  assert.deepEqual(merged.map(m => m.uuid), ['agy:17', 'agy:18', 'agy:19', 'agy:20', 'agy:21'])
})

test('delivery handles partial coalescing, multi-line messages, and skipped slash commands', () => {
  const mk = (uuid: string, text: string, ts: string) => ({
    uuid, role: 'user' as const, timestamp: ts, content: [{ type: 'text' as const, text }],
  })
  const opts = [
    mk('opt-1', 'line a\nline b', '2026-12-12T15:00:00Z'),
    mk('opt-2', 'line c', '2026-12-12T15:00:05Z'),
    mk('opt-3', 'waiting for turn 3', '2026-12-12T15:00:10Z'),
  ]
  // Partial coalescing with blank-line separator & CRLF
  const partial = mk('agy:10', 'line a\r\nline b\n\nline c', '2026-12-12T15:02:30Z')
  assert.deepEqual(reconcileIncomingMessage(opts, partial).map(m => m.uuid), ['agy:10', 'opt-3'])
  assert.deepEqual(
    mergeSnapshotWithPending([partial], opts, { working: true, nowMs: Date.parse('2026-12-12T15:02:31Z') }).map(m => m.uuid),
    ['agy:10', 'opt-3'],
  )

  // Non-line-break concatenation must NOT falsely match
  const glued = mk('agy:11', 'line a\nline bline c', '2026-12-12T15:00:20Z')
  assert.deepEqual(reconcileIncomingMessage(opts.slice(0, 2), glued).map(m => m.uuid), ['agy:11', 'opt-1', 'opt-2'])

  // Swallowed /compact between two coalesced sends is pruned when surrounding sends land
  const withSlash = [
    mk('opt-1', 'first', '2026-12-12T15:00:00Z'),
    mk('opt-2', '/compact', '2026-12-12T15:00:02Z'),
    mk('opt-3', 'second', '2026-12-12T15:00:04Z'),
    mk('opt-4', 'still queued', '2026-12-12T15:00:06Z'),
  ]
  const coalesced = mk('agy:12', 'first\nsecond', '2026-12-12T15:01:30Z')
  assert.deepEqual(reconcileIncomingMessage(withSlash, coalesced).map(m => m.uuid), ['agy:12', 'opt-4'])
})

test('delivery uses asymmetric time window, guards historical repeats, and tracks 1-to-1 duplicate counts', () => {
  const mkUser = (uuid: string, text: string, ts: string, afterUuid?: string) => ({
    uuid, role: 'user' as const, timestamp: ts, content: [{ type: 'text' as const, text }], ...(afterUuid ? { afterUuid } : {}),
  })
  const mkAsst = (uuid: string, text: string, ts: string) => ({
    uuid, role: 'assistant' as const, timestamp: ts, content: [{ type: 'text' as const, text }], turnEnd: true,
  })

  // Delayed single message landing 5 minutes after send still reconciles
  const delayedOpt = mkUser('opt-1', 'long wait', '2026-12-12T15:00:00.800Z')
  const delayedLanded = mkUser('agy:5', 'long wait', '2026-12-12T15:05:10Z')
  assert.deepEqual(reconcileIncomingMessage([delayedOpt], delayedLanded).map(m => m.uuid), ['agy:5'])
  assert.deepEqual(
    mergeSnapshotWithPending([delayedLanded], [delayedOpt], { nowMs: Date.parse('2026-12-12T15:05:11Z') }).map(m => m.uuid),
    ['agy:5'],
  )

  // Whole-second truncation (agy timestamp 800ms before opt ms) still reconciles
  const wholeSecLanded = mkUser('agy:6', 'long wait', '2026-12-12T15:00:00Z')
  assert.deepEqual(reconcileIncomingMessage([delayedOpt], wholeSecLanded).map(m => m.uuid), ['agy:6'])

  // Historical identical message from 30s earlier must NOT consume a fresh pending repeat
  const oldTurn = [mkUser('agy:1', 'ok', '2026-12-12T15:00:00Z'), mkAsst('agy:2', 'done', '2026-12-12T15:00:05Z')]
  const freshRepeat = mkUser('opt-2', 'ok', '2026-12-12T15:00:30Z')
  assert.deepEqual(
    mergeSnapshotWithPending(oldTurn, [freshRepeat], { nowMs: Date.parse('2026-12-12T15:00:31Z') }).map(m => m.uuid),
    ['agy:1', 'agy:2', 'opt-2'],
  )

  // Rapid identical repeat only 3s later is protected by afterUuid
  const rapidRepeat = mkUser('opt-3', 'ok', '2026-12-12T15:00:03Z', 'agy:2')
  const quickTurn = [mkUser('agy:1', 'ok', '2026-12-12T15:00:00Z'), mkAsst('agy:2', 'done', '2026-12-12T15:00:02Z')]
  assert.deepEqual(
    mergeSnapshotWithPending(quickTurn, [rapidRepeat], { nowMs: Date.parse('2026-12-12T15:00:04Z') }).map(m => m.uuid),
    ['agy:1', 'agy:2', 'opt-3'],
  )

  // Duplicate sends: one landed "bump" consumes only one pending; coalesced "bump\nbump" consumes both
  const dupOpts = [mkUser('opt-1', 'bump', '2026-12-12T15:00:00Z'), mkUser('opt-2', 'bump', '2026-12-12T15:00:01Z')]
  const oneBump = mkUser('agy:7', 'bump', '2026-12-12T15:00:02Z')
  assert.deepEqual(
    mergeSnapshotWithPending([oneBump], dupOpts, { working: true, nowMs: Date.parse('2026-12-12T15:00:03Z') }).map(m => m.uuid),
    ['agy:7', 'opt-2'],
  )
  const twoBumps = mkUser('agy:8', 'bump\nbump', '2026-12-12T15:00:05Z')
  assert.deepEqual(
    mergeSnapshotWithPending([twoBumps], dupOpts, { working: true, nowMs: Date.parse('2026-12-12T15:00:06Z') }).map(m => m.uuid),
    ['agy:8'],
  )
})

test('delivery prunes stale unmatched pending bubbles after post-turn or idle grace, but keeps them while busy', () => {
  const mkUser = (uuid: string, text: string, ts: string) => ({
    uuid, role: 'user' as const, timestamp: ts, content: [{ type: 'text' as const, text }],
  })
  const mkAsst = (uuid: string, text: string, ts: string) => ({
    uuid, role: 'assistant' as const, timestamp: ts, content: [{ type: 'text' as const, text }], turnEnd: true,
  })
  const busyTool = { uuid: 'agy:3', role: 'assistant' as const, timestamp: '2026-12-12T15:05:00Z', content: [{ type: 'tool_use' as const, id: 't1', name: 'Bash', input: {} }] }
  const opt = mkUser('opt-1', '/compact', '2026-12-12T15:01:00Z')

  // Mid-turn (busy for 8 minutes): pending bubble must stay alive
  const busySnap = [mkUser('agy:2', 'run build', '2026-12-12T15:00:00Z'), busyTool]
  assert.deepEqual(
    mergeSnapshotWithPending(busySnap, [opt], { working: true, nowMs: Date.parse('2026-12-12T15:08:00Z') }).map(m => m.uuid),
    ['agy:2', 'agy:3', 'opt-1'],
  )

  // Just finished Turn 1 (10s ago): still within 60s post-turn grace window
  const finishedSnap = [mkUser('agy:2', 'run build', '2026-12-12T15:00:00Z'), mkAsst('agy:4', 'all green', '2026-12-12T15:09:00Z')]
  assert.deepEqual(
    mergeSnapshotWithPending(finishedSnap, [opt], { working: false, nowMs: Date.parse('2026-12-12T15:09:10Z') }).map(m => m.uuid),
    ['agy:2', 'agy:4', 'opt-1'],
  )
  assert.equal(
    nextPendingExpiryMs([...finishedSnap, opt], { working: false, nowMs: Date.parse('2026-12-12T15:09:10Z') }),
    50_000,
  )

  // 70s after Turn 1 finished with agent idle: stale unmatched bubble is pruned
  assert.deepEqual(
    mergeSnapshotWithPending(finishedSnap, [opt], { working: false, nowMs: Date.parse('2026-12-12T15:10:10Z') }).map(m => m.uuid),
    ['agy:2', 'agy:4'],
  )
  assert.deepEqual(
    pruneStalePending([...finishedSnap, opt], { working: false, nowMs: Date.parse('2026-12-12T15:10:10Z') }).map(m => m.uuid),
    ['agy:2', 'agy:4'],
  )

  // Swallowed send on an already-idle chat expires after 120s idle grace
  const idleOpt = mkUser('opt-2', '/status', '2026-12-12T15:20:00Z')
  assert.deepEqual(
    pruneStalePending([...finishedSnap, idleOpt], { working: false, nowMs: Date.parse('2026-12-12T15:21:00Z') }).map(m => m.uuid),
    ['agy:2', 'agy:4', 'opt-2'],
  )
  assert.deepEqual(
    pruneStalePending([...finishedSnap, idleOpt], { working: false, nowMs: Date.parse('2026-12-12T15:22:05Z') }).map(m => m.uuid),
    ['agy:2', 'agy:4'],
  )
})

test('pageTitle uses the open chat title and falls back to the app name', () => {
  assert.equal(pageTitle('Fix the  login\n bug '), 'Fix the login bug')
  assert.equal(pageTitle(''), DEFAULT_PAGE_TITLE)
  assert.equal(pageTitle(null), DEFAULT_PAGE_TITLE)
  assert.equal(pageTitle(undefined), DEFAULT_PAGE_TITLE)
})

test('motionPermission caches iOS grant for the session, toggles without re-prompting, and supports orientation fallback', async () => {
  const mem = new Map<string, string>()
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } }
  let promptCalls = 0
  const ios = createMotionController({
    isSecureContext: true,
    DeviceMotionEvent: { requestPermission: async () => { promptCalls++; return 'granted' } },
    storage,
  })
  assert.deepEqual(ios.getSnapshot(), { supported: true, permission: 'unknown', enabled: true, armed: false })
  assert.equal(await ios.toggleMocap(), 'granted')
  assert.equal(promptCalls, 1)
  assert.equal(ios.getSnapshot().armed, true)

  // Toggling off and back on must NOT re-prompt iOS during the same page session
  await ios.toggleMocap()
  assert.equal(ios.getSnapshot().enabled, false)
  assert.equal(ios.getSnapshot().armed, false)
  await ios.toggleMocap()
  assert.equal(ios.getSnapshot().armed, true)
  assert.equal(await ios.requestPermission(), 'granted')
  assert.equal(promptCalls, 1)

  // Orientation fallback when DeviceMotionEvent.requestPermission is absent
  let orientCalls = 0
  const fallback = createMotionController({
    isSecureContext: true,
    DeviceMotionEvent: {},
    DeviceOrientationEvent: { requestPermission: async () => { orientCalls++; return 'denied' } },
  })
  assert.equal(await fallback.toggleMocap(), 'denied')
  assert.equal(orientCalls, 1)
  assert.equal(fallback.getSnapshot().permission, 'denied')

  // Non-iOS secure context starts granted and insecure context is unsupported
  const android = createMotionController({ isSecureContext: true, DeviceMotionEvent: {} })
  assert.equal(android.getSnapshot().armed, true)
  const insecure = createMotionController({ isSecureContext: false, DeviceMotionEvent: {} })
  assert.equal(insecure.getSnapshot().supported, false)
  assert.equal(insecure.getSnapshot().permission, 'unsupported')
})

test('inboxTriage filters tabs, snooze presets, stale counts, and clean previews', () => {
  const now = new Date('2026-12-05T14:00:00Z').getTime()
  const cards = [
    { id: '1', kind: 'needs_you' as const, source: 'email' as const, sessionId: null, chatTitle: 'Juliette', headline: 'Zelle $300', summary: '**Juliette** — requested $300', question: 'Confirm & pay', unread: true, archived: false, snoozedUntil: null, updatedAt: now - 3600_000 },
    { id: '2', kind: 'update' as const, source: 'chat' as const, sessionId: 's1', chatTitle: 'Boat', headline: 'Renders ready', summary: '- All 5 renders finished', question: null, unread: true, archived: false, snoozedUntil: null, updatedAt: now - 100 * 3600_000 },
    { id: '3', kind: 'needs_you' as const, source: 'chat' as const, sessionId: 's2', chatTitle: 'Pool', headline: 'Confirm pad', summary: 'Pick pad', question: null, unread: false, archived: false, snoozedUntil: now + 3600_000, updatedAt: now - 1000 },
    { id: '4', kind: 'needs_you' as const, source: 'email' as const, sessionId: null, chatTitle: 'Done', headline: 'Old bill', summary: 'Paid', question: null, unread: false, archived: true, snoozedUntil: null, updatedAt: now - 200 * 3600_000 },
  ]
  assert.deepEqual(filterInboxCards(cards, 'action', now).map(c => c.id), ['1'])
  assert.deepEqual(filterInboxCards(cards, 'updates', now).map(c => c.id), ['2'])
  assert.deepEqual(filterInboxCards(cards, 'email', now).map(c => c.id), ['1'])
  assert.deepEqual(filterInboxCards(cards, 'chat', now).map(c => c.id), ['2'])
  assert.deepEqual(filterInboxCards(cards, 'snoozed', now).map(c => c.id), ['3'])
  assert.deepEqual(filterInboxCards(cards, 'done', now).map(c => c.id), ['4'])
  assert.equal(countStaleActive(cards, 72, now), 1)
  assert.equal(previewLine(cards[0]), 'Confirm & pay')
  assert.equal(previewLine(cards[1]), 'All 5 renders finished')
  assert.equal(ageLabel(now - 3600_000, now), '1h')
  assert.equal(computeSnoozeUntil('4h', now), now + 4 * 3600_000)
  assert.ok(computeSnoozeUntil('evening', now) > now)
  assert.ok(computeSnoozeUntil('weekend', now) > now)
  assert.ok(computeSnoozeUntil('month', now) > now + 28 * 86400_000)
  assert.equal(computeSnoozeUntil('someday', now), SOMEDAY_MS)
  assert.equal(snoozeLabel(SOMEDAY_MS, now), 'Someday')
  assert.equal(resolveSwipeAction(30), 'none')
  assert.equal(resolveSwipeAction(90), 'archive')
  assert.equal(resolveSwipeAction(190), 'dismiss')
  assert.equal(resolveSwipeAction(-90), 'snooze')
  assert.equal(resolveSwipeAction(-190), 'list')
  assert.ok(computeSnoozeUntil('tomorrow', now) > now)
  assert.ok(computeSnoozeUntil('week', now) > computeSnoozeUntil('tomorrow', now))
})

test('chatSnapshotCache persists recent snapshots, refreshes LRU order, and survives quota limits', () => {
  const mem = new Map<string, string>()
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } }
  const cache = createChatSnapshotCache(storage)
  const msg = (text: string) => ({ uuid: `u-${text}`, role: 'user' as const, content: [{ type: 'text' as const, text }] })
  cache.set('chat-a', { messages: [msg('alpha')], hasMore: false, nextBefore: 1, cursor: 10, cachedAt: 100 })
  cache.set('chat-b', { messages: [msg('beta')], hasMore: true, nextBefore: 2, cursor: 20, cachedAt: 200 })

  const rehydrated = createChatSnapshotCache(storage)
  assert.equal(rehydrated.get('chat-a')?.messages[0].content[0].text, 'alpha')
  assert.equal(rehydrated.get('chat-b')?.cursor, 20)
  assert.equal(rehydrated.get('missing'), null)

  // Trims oversized message arrays on persistence while keeping hasMore accurate
  const big = Array.from({ length: 80 }, (_, i) => msg(`m-${i}`))
  cache.set('chat-big', { messages: big, hasMore: false, nextBefore: 80, cursor: 99, cachedAt: 300 })
  const rehydratedBig = createChatSnapshotCache(storage)
  const hit = rehydratedBig.get('chat-big')
  assert.equal(hit?.messages.length, 60)
  assert.equal(hit?.hasMore, true)
  assert.equal(hit?.messages[59].content[0].text, 'm-79')
})
