import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPrefsService } from '../server/core/prefs.js'
import { createBriefService } from '../server/core/brief.js'
import { buildSystemPrompt } from '../server/prompts.js'

test('PREFS.md read/write/default and system prompt injection', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-prefs-'))
  try {
    const prefs = createPrefsService({ wikiDir: dir, maxChars: 200 })
    assert.equal(prefs.readRaw(), '')
    assert.equal(prefs.ensureDefault(), true)
    assert.equal(prefs.ensureDefault(), false)
    assert.ok(prefs.readRaw().includes('Personal Preferences'))
    assert.ok(prefs.readForPrompt().length <= 200)

    prefs.write('Always summarize X posts in 3 bullets.')
    const prompt = buildSystemPrompt({
      id: '11111111-1111-4111-8111-111111111111',
      cwd: dir,
      port: 4875,
      wikiDir: dir,
      userPrefs: prefs.readForPrompt(),
      memorySummary: 'Auto memory line',
    })
    assert.ok(prompt.includes('Always summarize X posts in 3 bullets.'))
    assert.ok(prompt.indexOf('User preferences') < prompt.indexOf('Memory summary'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Brief store CRUD, URL deduplication, scratchpad, and discuss', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-brief-'))
  try {
    let createdPrompt = ''
    const brief = createBriefService({
      file: path.join(dir, 'brief.json'),
      wikiDir: dir,
      createChat: async ({ prompt }) => { createdPrompt = prompt; return { id: '22222222-2222-4222-8222-222222222222' } },
    })
    const a = brief.add({ bucket: 'buy', title: 'Widget', url: 'https://amazon.com/dp/B001', price: '$19.99', summary: 'Handy tool' })
    const a2 = brief.add({ bucket: 'buy', title: 'Widget Pro', url: 'https://amazon.com/dp/B001', price: '$24.99' })
    assert.equal(a.id, a2.id, 'open URL should deduplicate')
    assert.equal(brief.counts().buy, 1)

    const discussed = await brief.discuss(a.id)
    assert.equal(discussed.session.id, '22222222-2222-4222-8222-222222222222')
    assert.ok(createdPrompt.includes('Widget Pro'))

    brief.update(a.id, { status: 'archived' })
    assert.equal(brief.counts().buy, 0)
    assert.equal(brief.counts().archived, 1)

    brief.writeScratchpad('# Morning notes\nShip Brief tab.')
    assert.equal(brief.readScratchpad().content, '# Morning notes\nShip Brief tab.')
    brief.remove(a.id)
    assert.equal(brief.list({ status: 'all' }).length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
