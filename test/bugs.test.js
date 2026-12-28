import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildBugPrompt, buildBugTitle, createBugService, validateScreenshotPath } from '../server/core/bugs.js'
import { createInboxService } from '../server/core/inbox.js'
import { createJsonState } from '../server/state.js'

test('buildBugTitle prefixes Bug: and falls back cleanly from title -> note -> route', () => {
  assert.equal(buildBugTitle({ title: 'Paste broken' }), 'Bug: Paste broken')
  assert.equal(buildBugTitle({ title: 'Bug: already prefixed' }), 'Bug: already prefixed')
  assert.equal(buildBugTitle({ note: '  First line of report\nSecond line' }), 'Bug: First line of report')
  assert.equal(buildBugTitle({ route: 'inbox' }), 'Bug: inbox screenshot')
})

test('validateScreenshotPath allows files inside uploadsDir and rejects traversal or outside symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-bugs-unit-'))
  try {
    const uploadsDir = path.join(root, 'uploads')
    fs.mkdirSync(uploadsDir, { recursive: true })
    const good = path.join(uploadsDir, 'shot.png')
    const outside = path.join(root, 'secret.txt')
    const linkInside = path.join(uploadsDir, 'escape.png')
    fs.writeFileSync(good, 'pngdata')
    fs.writeFileSync(outside, 'secret')
    fs.symlinkSync(outside, linkInside)

    assert.equal(validateScreenshotPath(null, uploadsDir), null)
    assert.equal(validateScreenshotPath('', uploadsDir), null)
    assert.equal(validateScreenshotPath(good, uploadsDir), fs.realpathSync(good))
    assert.throws(() => validateScreenshotPath(outside, uploadsDir), err => err.status === 400)
    assert.throws(() => validateScreenshotPath(linkInside, uploadsDir), err => err.status === 400)
    assert.throws(() => validateScreenshotPath(path.join(uploadsDir, 'missing.png'), uploadsDir), err => err.status === 400)
    assert.throws(() => validateScreenshotPath(`${good}\0`, uploadsDir), err => err.status === 400)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('createBugService creates a separate bug chat in appDir and an Inbox card with screenshot attachment', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-bugs-svc-'))
  try {
    const uploadsDir = path.join(root, 'uploads')
    const appDir = path.join(root, 'feather-v3')
    fs.mkdirSync(uploadsDir, { recursive: true })
    fs.mkdirSync(appDir, { recursive: true })
    const shotPath = path.join(uploadsDir, 'abc-bug.png')
    fs.writeFileSync(shotPath, 'fake-png-bytes')

    const createdCalls = []
    const chats = {
      async createChat(opts) {
        createdCalls.push(opts)
        return { id: '11111111-1111-4111-8111-111111111111', cwd: opts.cwd, agent: opts.agent || 'claude', title: opts.title, status: 'ready' }
      },
    }
    const inbox = createInboxService({
      file: path.join(root, 'inbox.json'),
      llm: { summarizeForInbox: async () => ({ headline: 'x', summary: 'x', needsYou: false, question: null }) },
      chatsState: createJsonState({ file: path.join(root, 'chats.json'), defaultValue: {} }),
    })

    const bugs = createBugService({
      config: { uploadsDir, appDir },
      chats,
      inbox,
      nowFn: () => Date.parse('2026-12-16T01:45:00.000Z'),
    })

    await assert.rejects(() => bugs.fileBug({}), err => err.status === 400)

    const res = await bugs.fileBug({
      note: 'Buttons overlap on iPhone inbox header',
      screenshotPath: shotPath,
      context: {
        route: 'inbox',
        hash: '#',
        sourceSessionId: '22222222-2222-4222-8222-222222222222',
        sourceChatTitle: 'Origin Chat',
        viewport: '390x844',
        layout: {
          installed: true, innerHeight: 785, visualHeight: 785, offsetTop: 59, offsetLeft: 0,
          rootHeight: 844, bodyHeight: 844, screenHeight: 844, safeArea: [59, 0, 34, 0],
        },
        buildVersion: 'test-build',
        recentErrors: ['01:44:59 TypeError: boom'],
      },
      requestId: 'req-bug-1',
    })

    assert.equal(res.ok, true)
    assert.equal(createdCalls.length, 1)
    assert.equal(createdCalls[0].cwd, appDir)
    assert.equal(createdCalls[0].title, 'Bug: Buttons overlap on iPhone inbox header')
    assert.match(createdCalls[0].prompt, /\[Attached image: .*abc-bug\.png\]/)
    assert.match(createdCalls[0].prompt, /Route: inbox/)
    assert.match(createdCalls[0].prompt, /Viewport: 390x844/)
    assert.match(createdCalls[0].prompt, /Installed app: yes/)
    assert.match(createdCalls[0].prompt, /innerHeight 785, root 844, body 844, screen 844/)
    assert.match(createdCalls[0].prompt, /height 785, offsetTop 59, offsetLeft 0/)
    assert.match(createdCalls[0].prompt, /Safe area .*59, 0, 34, 0/)
    assert.match(createdCalls[0].prompt, /TypeError: boom/)

    const cards = inbox.list()
    assert.equal(cards.length, 1)
    assert.equal(cards[0].sessionId, '11111111-1111-4111-8111-111111111111')
    assert.equal(cards[0].kind, 'needs_you')
    assert.equal(cards[0].unread, true)
    assert.equal(cards[0].headline, 'Bug: Buttons overlap on iPhone inbox header')
    assert.equal(cards[0].attachments?.length, 1)
    assert.equal(cards[0].attachments[0].type, 'image')
    assert.equal(cards[0].attachments[0].target, fs.realpathSync(shotPath))

    // Prompt builder without screenshot still works for text-only bugs
    const textOnlyPrompt = buildBugPrompt({ note: 'Cannot paste', context: { route: 'chat' } })
    assert.doesNotMatch(textOnlyPrompt, /\[Attached image:/)
    assert.match(textOnlyPrompt, /Cannot paste/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
