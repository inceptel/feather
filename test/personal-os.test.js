import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPrefsService } from '../server/core/prefs.js'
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
    assert.equal(prefs.readSummary(), '')
    const summary = path.join(dir, 'memory_summary.md')
    fs.writeFileSync(summary, '  Existing summary\n' + 'x'.repeat(2500))
    assert.equal(prefs.readSummary().length, 2400)
    const prompt = buildSystemPrompt({
      id: '11111111-1111-4111-8111-111111111111',
      cwd: dir,
      port: 4875,
      wikiDir: dir,
      userPrefs: prefs.readForPrompt(),
      memorySummary: prefs.readSummary(),
    })
    assert.ok(prompt.includes('Always summarize X posts in 3 bullets.'))
    assert.ok(prompt.includes('Existing summary'))
    assert.ok(prompt.indexOf('User preferences') < prompt.indexOf('Memory summary'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
