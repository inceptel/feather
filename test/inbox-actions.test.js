import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createJsonState, isRecord } from '../server/state.js'
import { createLlmClient } from '../server/core/llm.js'
import { createInboxService } from '../server/core/inbox.js'
import { createInboxActions, renderInboxPwaHtml, retractOmpUserTurn } from '../server/core/inbox-actions.js'
import { createAutoSwipeService, SOMEDAY_MS } from '../server/core/inbox-autoswipe.js'
import { createInboxVoiceService } from '../server/core/inbox-voice.js'

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'feather3-inbox-actions-'))
}

test('huhAll sends rich HUH to OMP and plain huh to non-OMP without auto-archiving', async () => {
  const dir = tmpDir()
  try {
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    chatsState.write({
      sOmp: { agent: 'omp', title: 'Trip planner' },
      sClaude: { agent: 'claude', title: 'Pool pump' },
    })
    const sent = []
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      sendToChat: async (id, text) => { sent.push({ id, text }); return { ok: true } },
      createChat: async () => ({ id: 'new-1', agent: 'omp', title: 'New' }),
    })
    await inbox.addDigest({ title: 'Trip planner', summary: 'Hotels ready', kind: 'update', source: 'chat', sessionId: 'sOmp' })
    await inbox.addDigest({ title: 'Pool pump', summary: 'Check covers', kind: 'needs_you', source: 'chat', sessionId: 'sClaude' })

    const actions = createInboxActions({
      inbox,
      chats: { sendToChat: async (id, text) => { sent.push({ id, text }); return { ok: true } } },
      chatsState,
      llm: createLlmClient({ gateways: [] }),
      ompSessionsDir: path.join(dir, 'omp'),
    })

    const res = await actions.huhAll()
    assert.equal(res.count, 2)
    const ompSend = sent.find(x => x.id === 'sOmp')
    const claudeSend = sent.find(x => x.id === 'sClaude')
    assert.match(ompSend.text, /Nothing to see here/)
    assert.equal(claudeSend.text, 'huh')
    // Must never auto-archive on HUH
    assert.equal(inbox.list().length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('routeMessage matches existing chat or spawns OMP, and OMP-only reroute retracts JSONL turn', async () => {
  const dir = tmpDir()
  try {
    const ompDir = path.join(dir, 'omp-sessions')
    fs.mkdirSync(path.join(ompDir, 'sOmp1'), { recursive: true })
    const jsonl = path.join(ompDir, 'sOmp1', 'session.jsonl')
    fs.writeFileSync(jsonl, [
      JSON.stringify({ type: 'session', id: 'omp-uuid-1', cwd: dir }),
      JSON.stringify({ type: 'message', id: 'u1', message: { role: 'user', content: 'first message' } }),
      JSON.stringify({ type: 'message', id: 'a1', message: { role: 'assistant', content: 'first reply' } }),
      JSON.stringify({ type: 'message', id: 'u2', message: { role: 'user', content: 'tell Laurie 2027 HOA dues stay 637' } }),
      JSON.stringify({ type: 'message', id: 'a2', message: { role: 'assistant', content: 'partial reply' } }),
    ].join('\n') + '\n')

    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    chatsState.write({
      sOmp1: { agent: 'omp', title: 'Broadwater HOA 2027 dues' },
      sTarget: { agent: 'agy', title: 'HOA Calendar' },
    })

    const sent = []
    const created = []
    const chats = {
      listSessions: () => [
        { id: 'sOmp1', agent: 'omp', title: 'Broadwater HOA 2027 dues' },
        { id: 'sTarget', agent: 'agy', title: 'HOA Calendar' },
      ],
      sendToChat: async (id, text) => { sent.push({ id, text }); return { ok: true } },
      createChat: async (opts) => {
        const entry = { id: 'sNewOmp', agent: opts.agent || 'omp', title: opts.title }
        created.push(opts)
        chatsState.update(cur => ({ ...cur, [entry.id]: entry }))
        return entry
      },
      interruptChat: async () => ({ ok: true }),
    }
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      sendToChat: chats.sendToChat,
      createChat: chats.createChat,
    })
    await inbox.addDigest({
      title: 'Broadwater HOA 2027 dues',
      summary: 'Laurie asked about 2027 HOA dues',
      kind: 'needs_you',
      source: 'chat',
      sessionId: 'sOmp1',
      attachments: [{ type: 'image', title: 'Dues chart', target: '/tmp/dues.png' }],
    })
    assert.equal(inbox.list()[0].attachments.length, 1)

    const actions = createInboxActions({
      inbox,
      chats,
      chatsState,
      llm: createLlmClient({ gateways: [] }),
      ompSessionsDir: ompDir,
    })

    // Existing match routes directly to sOmp1 with rerouteSupported=true
    const routed = await actions.routeMessage({ text: 'tell Laurie 2027 HOA dues stay 637' })
    assert.equal(routed.mode, 'existing')
    assert.equal(routed.targetSessionId, 'sOmp1')
    assert.equal(routed.rerouteSupported, true)

    // Reroute retracts u2+a2 from sOmp1 JSONL and sends to sTarget
    const moved = await actions.rerouteOmpTurn({
      fromSessionId: 'sOmp1',
      toSessionId: 'sTarget',
      text: 'tell Laurie 2027 HOA dues stay 637',
    })
    assert.equal(moved.retraction.retracted, true)
    assert.equal(moved.retraction.removedCount, 2)
    assert.equal(moved.toSessionId, 'sTarget')
    const afterLines = fs.readFileSync(jsonl, 'utf8').trim().split('\n')
    assert.equal(afterLines.length, 3)

    // Non-OMP session rejects JSON reroute cleanly
    await assert.rejects(
      () => actions.rerouteOmpTurn({ fromSessionId: 'sTarget', toSessionId: 'sOmp1', text: 'hello' }),
      /OMP/,
    )

    // Unrelated text spawns a new OMP chat
    const fresh = await actions.routeMessage({ text: 'book kyoto ryokan for april' })
    assert.equal(fresh.mode, 'new')
    assert.equal(fresh.targetSessionId, 'sNewOmp')
    assert.equal(created.length, 1)

    // keepOpen keeps inbox card open when replying conversationally
    const card = inbox.list()[0]
    const rep = await inbox.reply(card.id, 'sounds good', { keepOpen: true })
    assert.equal(rep.card.archived, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('renderInboxPwaHtml rewrites manifest and daylight iOS PWA meta tags', () => {
  const dir = tmpDir()
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head>
      <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      <meta name="apple-mobile-web-app-title" content="Feather" />
      <meta name="theme-color" content="#0b0f14" />
      <link rel="manifest" href="./manifest.json" />
      <title>Feather v3</title>
    </head><body></body></html>`)
    const out = renderInboxPwaHtml(dir)
    assert.match(out, /inbox-manifest\.json/)
    assert.match(out, /content="#f4f5f7"/)
    assert.match(out, /content="Feather Inbox"/)
    assert.match(out, /content="default"/)
    assert.equal(retractOmpUserTurn(path.join(dir, 'missing.jsonl'), 'x').retracted, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('autoSwipe rules apply to existing + incoming cards and moveCardToList files to Brief', async () => {
  const dir = tmpDir()
  try {
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    const briefItems = []
    const brief = { add: (item) => { briefItems.push(item); return { id: 'b-' + briefItems.length, ...item } } }
    let autoSwipe
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      sendToChat: async () => ({ ok: true }),
      createChat: async () => ({ id: 'new-1' }),
      onIncomingCard: (c) => autoSwipe ? autoSwipe.applyOnIncoming(c) : c,
    })
    autoSwipe = createAutoSwipeService({ file: path.join(dir, 'autoswipe.json'), brief, inbox })

    const c1 = await inbox.addDigest({ title: 'Rachio Rain Skip', chatTitle: 'Rachio', summary: 'Skipping watering', kind: 'needs_you', source: 'email' })
    const c2 = await inbox.addDigest({ title: 'Tax Alpha Insider', chatTitle: 'Tax Alpha Insider', summary: 'Wash sale note', kind: 'needs_you', source: 'email' })

    // Move c2 to Brief -> Read list & archive from Inbox
    const moved = autoSwipe.moveCardToList(c2.id, 'read')
    assert.equal(moved.bucket, 'read')
    assert.equal(moved.card.archived, true)
    assert.equal(briefItems.length, 1)
    assert.equal(briefItems[0].bucket, 'read')

    // Add Auto-Swipe rule for Rachio -> archive existing c1 and future incoming Rachio cards
    const added = autoSwipe.addRule({ match: 'Rachio', action: 'archive', applyExisting: true })
    assert.equal(added.appliedCount, 1)
    assert.equal(inbox.list().length, 0)

    const c3 = await inbox.addDigest({ title: 'Rachio schedule', chatTitle: 'Rachio', summary: 'Watering tomorrow', kind: 'needs_you', source: 'email' })
    assert.equal(c3.archived, true)

    // Add Auto-Swipe Someday rule
    autoSwipe.addRule({ match: 'SomedayVendor', action: 'snooze_someday', applyExisting: false })
    const c4 = await inbox.addDigest({ title: 'SomedayVendor ping', chatTitle: 'SomedayVendor', summary: 'FYI', kind: 'needs_you', source: 'email' })
    assert.equal(c4.snoozedUntil, SOMEDAY_MS)

    // Delete rule cleanly
    const del = autoSwipe.deleteRule(added.rule.id)
    assert.equal(del.ok, true)
    assert.equal(autoSwipe.listRules().length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('inboxVoice computes Auto-Tabs and executes multi-tool voice commands with undoIds', async () => {
  const dir = tmpDir()
  try {
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    chatsState.write({ s1: { agent: 'omp', title: 'HOA Dues' } })
    const brief = { add: (it) => ({ id: 'b1', ...it }) }
    const sent = []
    const chats = {
      listSessions: () => [{ id: 's1', agent: 'omp', title: 'HOA Dues' }],
      sendToChat: async (id, text) => { sent.push({ id, text }); return { ok: true } },
      createChat: async (opts) => ({ id: 'sNew', agent: 'omp', title: opts.title }),
    }
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      sendToChat: chats.sendToChat,
      createChat: chats.createChat,
    })
    const autoSwipe = createAutoSwipeService({ file: path.join(dir, 'autoswipe.json'), brief, inbox })
    const inboxActions = createInboxActions({ inbox, chats, chatsState, llm: createLlmClient({ gateways: [] }), ompSessionsDir: path.join(dir, 'omp') })

    const cTwilio = await inbox.addDigest({ title: 'Twilio reset', chatTitle: 'Twilio', summary: 'Password reset requested', kind: 'needs_you', source: 'email' })
    const cHoa = await inbox.addDigest({ title: 'HOA 2027 dues', chatTitle: 'Broadwater HOA', summary: 'Confirm $637.20', kind: 'needs_you', source: 'chat', sessionId: 's1' })
    const cDelta = await inbox.addDigest({ title: 'Delta flight credit', chatTitle: 'Delta Air Lines', summary: 'Case 23657110', kind: 'needs_you', source: 'email' })

    const voice = createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm: createLlmClient({ gateways: [] }) })

    // Fallback Auto-Tabs groups into clean topics
    const tabsRes = await voice.getAutoTabs()
    assert.ok(tabsRes.tabs.length >= 2)
    const allIds = tabsRes.tabs.flatMap(t => t.cardIds).sort()
    assert.deepEqual(allIds, [cTwilio.id, cHoa.id, cDelta.id].sort())

    // Voice command archives matching keyword cards and returns undoIds
    const cmd = await voice.executeVoiceCommand({ text: 'archive all the Twilio stuff' })
    assert.equal(cmd.ok, true)
    assert.deepEqual(cmd.undoIds, [cTwilio.id])
    assert.equal(inbox.list().length, 2)

    // Voice command snoozes selected card
    const snz = await voice.executeVoiceCommand({ text: 'snooze this to someday', selectedCardId: cDelta.id })
    assert.equal(snz.ok, true)
    assert.deepEqual(snz.undoIds, [cDelta.id])
    assert.equal(inbox.counts().snoozed, 1)

    // Screen-aware vision payload passes image_url + [ON SCREEN] context to multimodal LLM
    let seenUserPayload = null
    const mockVisionLlm = {
      complete: async ({ user }) => {
        seenUserPayload = user
        return { text: JSON.stringify({ spokenReply: 'Opened HOA.', actions: [{ tool: 'open_card', cardId: cHoa.id }] }) }
      },
    }
    const visionVoice = createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm: mockVisionLlm })
    const vRes = await visionVoice.executeVoiceCommand({
      text: 'open the HOA one on screen',
      activeTab: 'Home & HOA',
      visibleCardIds: [cHoa.id],
      screenImage: 'data:image/png;base64,iVBORw0KGgo=',
    })
    assert.equal(vRes.usedVision, true)
    assert.equal(vRes.openCardId, cHoa.id)
    assert.ok(Array.isArray(seenUserPayload))
    assert.match(seenUserPayload[0].text, /\[ON SCREEN\]/)
    assert.equal(seenUserPayload[1].type, 'image_url')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
