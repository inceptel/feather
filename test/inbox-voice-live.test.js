import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createJsonState, isRecord } from '../server/state.js'
import { createLlmClient } from '../server/core/llm.js'
import { createInboxService } from '../server/core/inbox.js'
import { createInboxActions } from '../server/core/inbox-actions.js'
import { createAutoSwipeService } from '../server/core/inbox-autoswipe.js'
import { createInboxVoiceService } from '../server/core/inbox-voice.js'
import { createInboxVoiceProviders } from '../server/core/inbox-voice-providers.js'
import { createInboxCopilotService, normalizeSuggestion } from '../server/core/inbox-copilot.js'
import { readLatestMessages } from '../server/core/stream.js'

test('InboxVoice intelligent chunk pagination holds premature chunks and executes stitched thought', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-voice-chunks-'))
  try {
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    const brief = { add: (it) => ({ id: 'b1', ...it }) }
    const chats = {
      listSessions: () => [],
      sendToChat: async () => ({ ok: true }),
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
    const cMeta = await inbox.addDigest({ title: 'Meta security login', chatTitle: 'Meta', summary: 'New login alert', kind: 'needs_you', source: 'email' })
    const cHoa = await inbox.addDigest({ title: 'Broadwater HOA', chatTitle: 'HOA', summary: 'Annual meeting', kind: 'needs_you', source: 'email' })

    const voice = createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm: createLlmClient({ gateways: [] }) })

    // Chunk 1: premature fragment ("so anything from Meta...") -> held, zero cards archived
    const r1 = await voice.executeVoiceCommand({ sessionId: 'live-1', text: 'so anything from Meta...', allowHold: true })
    assert.equal(r1.decision, 'hold')
    assert.deepEqual(r1.heldChunks, ['so anything from Meta...'])
    assert.equal(r1.executed.length, 0)
    assert.equal(inbox.list().length, 2)

    // Chunk 2: still incomplete filler ("actually wait...") -> paginated to 2 chunks
    const r2 = await voice.executeVoiceCommand({ sessionId: 'live-1', text: 'actually wait', allowHold: true })
    assert.equal(r2.decision, 'hold')
    assert.equal(r2.heldChunks.length, 2)
    assert.equal(inbox.list().length, 2)

    // Chunk 3: completes the thought -> stitches all chunks & archives Meta card!
    const r3 = await voice.executeVoiceCommand({ sessionId: 'live-1', text: 'just archive it', allowHold: true })
    assert.equal(r3.decision, 'execute')
    assert.deepEqual(r3.heldChunks, [])
    assert.deepEqual(r3.undoIds, [cMeta.id])
    assert.equal(inbox.list().length, 1)

    // Cancel phrase clears held chunks silently without touching remaining HOA card
    const h1 = await voice.executeVoiceCommand({ sessionId: 'live-2', text: 'that HOA one...', allowHold: true })
    assert.equal(h1.decision, 'hold')
    const disc = await voice.executeVoiceCommand({ sessionId: 'live-2', text: 'never mind', allowHold: true })
    assert.equal(disc.decision, 'discard')
    assert.equal(inbox.list().length, 1)

    // Force flush sends a held chunk immediately when user taps Send now
    const h2 = await voice.executeVoiceCommand({ sessionId: 'live-3', text: 'anything from HOA', allowHold: true })
    assert.equal(h2.decision, 'hold')
    const fl = await voice.executeVoiceCommand({ sessionId: 'live-3', forceFlush: true, selectedCardId: cHoa.id })
    assert.equal(fl.decision, 'execute')
    assert.equal(fl.heldChunks.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('InboxVoiceProviders lists hot-swap providers, connects Codex Live SDP, and runs vision brain with fallback', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-voice-prov-'))
  try {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(home, '.codex/auth.json'), JSON.stringify({
      tokens: { access_token: 'tok-codex', account_id: 'acct-1' },
    }))
    fs.writeFileSync(path.join(home, 'keyvault.txt'), 'GOOGLE_API_KEY=gk-test\nOPENROUTER_API_KEY=or-test\n')

    const calls = []
    const mockFetch = async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body })
      if (url.includes('/codex/realtime/calls')) {
        return { ok: true, status: 200, text: async () => 'v=0\r\no=codex-answer\r\n' }
      }
      if (url.includes('/v1/realtime/client_secrets')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ value: 'ek_live_123', expires_at: 9999999999 }) }
      }
      if (url.includes('/codex/responses')) {
        const body = JSON.parse(init.body)
        const hasImg = body.input[0].content.some(c => c.type === 'input_image')
        return {
          ok: true,
          status: 200,
          text: async () => `data: ${JSON.stringify({
            type: 'response.output_item.done',
            item: { type: 'message', content: [{ text: JSON.stringify({ decision: 'execute', spokenReply: hasImg ? 'Saw screen.' : 'Text only.', actions: [] }) }] },
          })}\n`,
        }
      }
      throw new Error(`unexpected url ${url}`)
    }

    const providers = createInboxVoiceProviders({ home, env: {}, fetchImpl: mockFetch })
    const list = providers.listProviders()
    assert.equal(list.defaultProvider, 'codex-live')
    assert.equal(list.providers.find(p => p.id === 'codex-live').ready, true)
    assert.equal(list.providers.find(p => p.id === 'gemini-live').hasKey, true)
    assert.equal(list.providers.find(p => p.id === 'openrouter-realtime').hasKey, true)

    const live = await providers.startLiveSession({ provider: 'codex-live', sdp: 'v=0\r\no=offer\r\n' })
    assert.equal(live.transport, 'webrtc-codex-live')
    assert.match(live.sdp, /codex-answer/)

    const rt = await providers.startLiveSession({ provider: 'openai-realtime' })
    assert.equal(rt.transport, 'webrtc-openai-realtime')
    assert.equal(rt.clientSecret, 'ek_live_123')

    await assert.rejects(() => providers.startLiveSession({ provider: 'gemini-live' }), /adapter slot/)

    const brain = await providers.completeCodexBrain({
      system: 'test',
      userText: 'archive Meta',
      imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    })
    assert.equal(brain.usedVision, true)
    assert.match(brain.text, /Saw screen/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('readLatestMessages exposes workingSince and latest tool intent while a chat is working', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-working-since-'))
  try {
    const fpath = path.join(dir, 'transcript.jsonl')
    const startIso = '2026-12-16T02:00:00.000Z'
    const lines = [
      JSON.stringify({ role: 'user', timestamp: startIso, content: [{ type: 'text', text: 'check HOA dues' }] }),
      JSON.stringify({ role: 'assistant', timestamp: '2026-12-16T02:00:05.000Z', content: [{ type: 'tool_use', name: 'read_file', intent: 'Reading HOA email' }] }),
    ]
    fs.writeFileSync(fpath, `${lines.join('\n')}\n`)
    const adapter = { parseLine: (l) => JSON.parse(l) }
    const snap = readLatestMessages(fpath, adapter, 10, 0)
    assert.equal(snap.working, true)
    assert.equal(snap.activeToolIntent, 'Reading HOA email')
    assert.equal(snap.workingSince, Date.parse(startIso))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('InboxCopilot validates and saves suggestions without mutating card state and records feedback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-copilot-'))
  try {
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      sendToChat: async () => ({ ok: true }),
      createChat: async (o) => ({ id: 's1', title: o.title }),
    })
    const c1 = await inbox.addDigest({ title: 'Rachio rain skip', chatTitle: 'Rachio', summary: 'Automated rain skip', kind: 'update', source: 'email' })
    const c2 = await inbox.addDigest({ title: 'HOA signers', chatTitle: 'Laurie', summary: 'Need two signers', kind: 'needs_you', source: 'email' })
    const copilot = createInboxCopilotService({ inbox, stateDir: dir, scriptPath: '' })

    const saved = copilot.saveSuggestions([
      { cardId: c1.id, action: 'archive', label: 'Archive · automated alert', reason: 'Rachio rain skip noise', confidence: 0.97 },
      { cardId: c2.id, action: 'snooze', snoozePreset: 'weekend', label: 'Snooze → Weekend', reason: 'Low-priority HOA admin', confidence: 0.85 },
      { cardId: 'nonexistent', action: 'archive', label: 'Skip' },
    ])
    assert.equal(saved.count, 2)

    const cards = inbox.list()
    assert.equal(cards.length, 2) // NEVER auto-archives!
    const got1 = cards.find(c => c.id === c1.id)
    const got2 = cards.find(c => c.id === c2.id)
    assert.equal(got1.archived, false)
    assert.equal(got1.suggestion.action, 'archive')
    assert.equal(got1.suggestion.confidence, 0.97)
    assert.equal(got2.suggestion.action, 'snooze')
    assert.equal(got2.suggestion.snoozePreset, 'weekend')

    const st = copilot.status()
    assert.equal(st.preppedCount, 2)
    assert.equal(st.pendingCount, 0)

    copilot.recordFeedback({ cardId: c1.id, cardTitle: 'Rachio', suggestedAction: 'archive', userAction: 'archive', accepted: true })
    const fb = copilot.readRecentFeedback(10)
    assert.equal(fb.length, 1)
    assert.equal(fb[0].accepted, true)
    assert.equal(normalizeSuggestion({ action: 'bogus' }), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
