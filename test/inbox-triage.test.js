import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createJsonState, isRecord } from '../server/state.js'
import { createLlmClient } from '../server/core/llm.js'
import { createInboxService, inferCardSource } from '../server/core/inbox.js'
import { renderInboxPwaHtml } from '../server/routes-static.js'
import { createFeatherServer } from '../server/index.js'
import { buildActionCards } from '../scripts/mail-digest.mjs'

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'feather3-inbox-'))
}

test('inbox skips foreground updates, auto-archives on reply and clearForSession', async () => {
  const dir = tmpDir()
  try {
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    chatsState.write({ c1: { agent: 'agy', title: 'Boat' }, c2: { agent: 'claude', title: 'Pool' } })
    const llm = createLlmClient({ gateways: [] })
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm,
      chatsState,
    })

    // Foreground routine update is skipped
    const skipped = await inbox.recordTurnEnd('c1', 'Done updating notes.', { isForeground: true })
    assert.equal(skipped, null)
    assert.equal(inbox.list().length, 0)

    // Background routine update appears in updates, not actionCount
    const bgUpdate = await inbox.recordTurnEnd('c1', 'Done updating notes. ![](map.png)', { isForeground: false })
    assert.equal(bgUpdate.kind, 'update')
    assert.equal(bgUpdate.source, 'chat')
    assert.deepEqual(bgUpdate.attachments, [{ type: 'image', target: 'map.png', title: 'map.png' }])
    assert.equal(inbox.actionCount(), 0)
    assert.equal(inbox.counts().updates, 1)

    // Foreground needs_you still surfaces so genuine blockers aren't missed
    const blocker = await inbox.recordTurnEnd('c2', 'Should I order the pump?', { isForeground: true })
    assert.equal(blocker.kind, 'needs_you')
    assert.equal(inbox.actionCount(), 1)

    // Opening/clearing session c1 archives its card
    const cleared = inbox.clearForSession('c1')
    assert.equal(cleared.cleared, 1)
    assert.equal(inbox.counts().updates, 0)

    // Replying to blocker archives it immediately
    assert.deepEqual(inbox.clearForSession(blocker.sessionId).ids, [blocker.id])
    assert.equal(inbox.actionCount(), 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('opening marks questions read, archives only updates and broadcasts the new counts', t => {
  const dir = tmpDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'inbox.json')
  const now = Date.now()
  const card = { sessionId: 'one', unread: true, archived: false, updatedAt: now }
  const cards = [
    { ...card, id: 'a', kind: 'needs_you' },
    { ...card, id: 'b', kind: 'update' },
    { ...card, id: 'c', kind: 'needs_you', sessionId: 'two' },
    { ...card, id: 'd', kind: 'needs_you', snoozedUntil: now + 60_000, unread: false },
  ]
  fs.writeFileSync(file, JSON.stringify({ cards }))
  const changes = []
  const inbox = createInboxService({ file, onUpdate: event => changes.push(event) })
  const open = id => inbox.clearForSession(id, { opened: true })
  assert.deepEqual(open('one').ids, ['b'])
  assert.deepEqual(inbox.list().map(c => [c.id, c.unread]), [['a', false], ['c', true], ['d', false]])
  assert.equal(changes[0].actionCount, 2)
  assert.equal(changes[0].counts.snoozed, 1)
  assert.equal(changes[0].unread, 1)
  assert.equal(open('one').cleared, 0)
  assert.equal(changes.length, 1)
  assert.equal(open('two').cleared, 0)
  assert.equal(changes[1].unread, 0)
  // Successful send and the fixed-chat Shortcut call this without opened.
  assert.deepEqual(inbox.clearForSession('one').ids, ['a', 'd'])
  assert.equal(inbox.counts().snoozed, 0)
  assert.equal(inbox.actionCount(), 1)
  inbox.mark('c', { archived: true })
  assert.equal(inbox.actionCount(), 0)
})

test('inbox auto-expires stale updates (>48h), preserves needs_you, snoozes and wakes', async () => {
  const dir = tmpDir()
  try {
    let now = 1_800_000_000_000
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      staleUpdateMs: 48 * 3600_000,
      nowFn: () => now,
    })

    const upd = await inbox.addDigest({ title: 'FYI note', summary: 'All done', kind: 'update', source: 'digest' })
    const act = await inbox.addDigest({ title: 'Pay bill', summary: 'Invoice due', kind: 'needs_you', source: 'email' })
    assert.equal(inbox.counts().action, 1)
    assert.equal(inbox.counts().updates, 1)

    // Snooze the action card for 4 hours
    inbox.mark(act.id, { snoozedUntil: now + 4 * 3600_000 })
    assert.equal(inbox.counts().action, 0)
    assert.equal(inbox.counts().snoozed, 1)

    // Advance 5 hours -> snoozed card wakes up, update is still fresh
    now += 5 * 3600_000
    assert.equal(inbox.counts().action, 1)
    assert.equal(inbox.counts().snoozed, 0)
    assert.equal(inbox.counts().updates, 1)

    // Advance 49 more hours -> update auto-archives, needs_you stays active
    now += 49 * 3600_000
    const active = inbox.list()
    assert.equal(active.length, 1)
    assert.equal(active[0].id, act.id)
    const all = inbox.list({ includeArchived: true })
    assert.equal(all.find(c => c.id === upd.id).archived, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('inbox dedupeKey, bulk clear + undo, and mail-digest individual action cards', async () => {
  const dir = tmpDir()
  try {
    let now = 1_800_000_000_000
    const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
    const inbox = createInboxService({
      file: path.join(dir, 'inbox.json'),
      llm: createLlmClient({ gateways: [] }),
      chatsState,
      staleUpdateMs: 0,
      nowFn: () => now,
    })

    const mailCards = buildActionCards([
      { id: 'm1', headline: 'Juliette requested $300 via Zelle', from: 'Juliette', subject: 'Zelle request', why: 'Cash shortfall', suggestedAction: 'Confirm then pay' },
      { id: 'm2', headline: 'Reply to Steve Nix', from: 'Steve Nix', subject: 'Landscaping', why: 'Asks if you will join', suggestedAction: 'Confirm attendance' },
    ])
    assert.equal(mailCards.length, 2)
    assert.equal(mailCards[0].source, 'email')
    assert.equal(mailCards[0].dedupeKey, 'email:id:m1')

    for (const c of mailCards) await inbox.addDigest(c)
    // Posting m1 again dedupes instead of creating a 3rd card
    await inbox.addDigest(mailCards[0])
    assert.equal(inbox.counts().email, 2)
    assert.equal(inbox.counts().action, 2)

    await inbox.addDigest({ title: 'Update 1', summary: 'x', kind: 'update', source: 'chat' })
    await inbox.addDigest({ title: 'Update 2', summary: 'y', kind: 'digest', source: 'digest' })
    assert.equal(inbox.counts().updates, 2)

    const bulk = inbox.bulkMark({ scope: 'updates', patch: { archived: true } })
    assert.equal(bulk.count, 2)
    assert.equal(inbox.counts().updates, 0)
    assert.equal(inbox.counts().action, 2)

    // Undo restores exact cleared IDs
    const undone = inbox.bulkMark({ ids: bulk.ids, patch: { archived: false, unread: true } })
    assert.equal(undone.count, 2)
    assert.equal(inbox.counts().updates, 2)

    // Source inference handles legacy cards cleanly
    assert.equal(inferCardSource({ headline: 'Schedule failed: foo (timeout)', summary: 'err' }), 'alert')
    assert.equal(inferCardSource({ headline: '1 request needs attention', summary: 'Needs action:\n- Zelle' }), 'email')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP inbox bulk and session clear endpoints work end to end', async () => {
  const dir = tmpDir()
  const wikiDir = path.join(dir, 'wiki')
  fs.mkdirSync(wikiDir, { recursive: true })
  fs.writeFileSync(path.join(wikiDir, 'Home.md'), '# Wiki')
  const stateDir = path.join(dir, 'state')
  fs.mkdirSync(stateDir)
  const legacyFile = path.join(stateDir, 'inbox-autoswipe.json')
  const legacyRules = JSON.stringify({ rules: [{ id: 'one', match: 'Approve PR', action: 'archive' }] })
  fs.writeFileSync(legacyFile, legacyRules)
  const instance = createFeatherServer({
    PORT: '0',
    HOME: dir,
    FEATHER_STATE_DIR: stateDir,
    FEATHER_PROJECTS_DIR: path.join(dir, 'projects'),
    FEATHER_WIKI_DIR: wikiDir,
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${instance.server.address().port}`
  try {
    await fetch(`${base}/api/inbox/digest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Chat update', summary: 'Done', kind: 'update', sessionId: 'sess-1' }),
    })
    await fetch(`${base}/api/inbox/digest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Approve PR', summary: 'Needs signoff', kind: 'needs_you', source: 'email', sessionId: 'sess-2' }),
    })

    assert.equal((await fetch(`${base}/api/inbox/autoswipe`)).status, 404)
    assert.equal(fs.readFileSync(legacyFile, 'utf8'), legacyRules)
    const initial = await fetch(`${base}/api/inbox`).then(r => r.json())
    assert.equal(initial.actionCount, 1)
    assert.equal(initial.counts.updates, 1)

    const cleared = await fetch(`${base}/api/inbox/session/sess-1/clear`, { method: 'POST' }).then(r => r.json())
    assert.equal(cleared.cleared, 1)

    const afterClear = await fetch(`${base}/api/inbox`).then(r => r.json())
    assert.equal(afterClear.counts.updates, 0)
    assert.equal(afterClear.actionCount, 1)

    const opened = await fetch(`${base}/api/inbox/session/sess-2/clear`, { method: 'POST' }).then(r => r.json())
    assert.equal(opened.cleared, 0)
    const { cards, actionCount, unread } = await fetch(`${base}/api/inbox`).then(r => r.json())
    assert.equal(actionCount, 1)
    assert.equal(unread, 0)
    assert.equal(cards[0].sessionId, 'sess-2')
    assert.equal(cards[0].unread, false)

    const bulk = await fetch(`${base}/api/inbox/bulk`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'source', source: 'email', patch: { archived: true } }),
    }).then(r => r.json())
    assert.equal(bulk.count, 1)
    assert.equal(bulk.actionCount, 0)

    // The real chat now takes replies. Only a successful send clears the question.
    const chat = 'sess-2'
    const question = await instance.services.inbox.addDigest({ title: 'Review?', kind: 'needs_you', sessionId: chat })
    const send = () => fetch(`${base}/api/sessions/${chat}/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Looks good' }),
    })
    instance.services.chats.sendToChat = async () => { throw Object.assign(new Error('busy'), { status: 409 }) }
    assert.equal((await send()).status, 409)
    assert.equal(instance.services.inbox.list()[0].id, question.id)
    const delivered = []
    instance.services.chats.sendToChat = async (id, text) => { delivered.push({ id, text }); return { ok: true } }
    assert.equal((await send()).status, 200)
    assert.deepEqual(delivered, [{ id: chat, text: 'Looks good' }])
    assert.equal(instance.services.inbox.list().length, 0)
  } finally {
    instance.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('renderInboxPwaHtml uses the Inbox manifest and title with the shared dark theme', () => {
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
    assert.match(out, /content="#0b0f14"/)
    assert.match(out, /content="Feather Inbox"/)
    assert.match(out, /content="black-translucent"/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
