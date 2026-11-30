import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPrefsService } from '../server/core/prefs.js'
import { createBriefService } from '../server/core/brief.js'
import { createIntakeService, guessBucket } from '../server/core/intake.js'
import { buildSystemPrompt } from '../server/prompts.js'
import { createFeatherServer } from '../server/index.js'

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

test('Intake auto-router classifies links, extracts X/HTML, and enforces token auth over HTTP', async () => {
  assert.equal(guessBucket({ url: 'https://www.amazon.com/dp/B123' }), 'buy')
  assert.equal(guessBucket({ url: 'https://youtu.be/abc123' }), 'watch')
  assert.equal(guessBucket({ url: 'https://example.com/essay' }), 'read')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-intake-'))
  try {
    const brief = createBriefService({ file: path.join(root, 'brief.json'), wikiDir: root })
    const fetchedUrls = []
    const mockFetch = async (url) => {
      fetchedUrls.push(url)
      if (url.startsWith('https://api.fxtwitter.com/')) {
        return { ok: true, json: async () => ({ tweet: { author: { screen_name: 'demo' }, text: 'AI agents replace Gmail.' } }) }
      }
      return { ok: true, text: async () => '<html><title>Test Item</title><meta property="product:price:amount" content="42.00"><body>Great gear</body></html>' }
    }
    const intake = createIntakeService({
      tokenFile: path.join(root, 'intake-token'),
      brief,
      fetchImpl: mockFetch,
    })

    // SSRF guard: private IP must not be fetched
    await intake.capture({ url: 'http://127.0.0.1:4875/secret', note: 'local test' })
    assert.equal(fetchedUrls.length, 0, 'must not fetch loopback URLs')

    // X link via fxtwitter
    const xRes = await intake.capture({ text: 'https://x.com/demo/status/12345 interesting thread' })
    assert.equal(xRes.item.bucket, 'read')
    assert.ok(xRes.item.title.includes('@demo'))
    assert.equal(xRes.item.note, 'interesting thread')

    // Amazon link → buy + price extraction
    const buyRes = await intake.capture({ url: 'https://www.amazon.com/dp/B001' })
    assert.equal(buyRes.item.bucket, 'buy')
    assert.equal(buyRes.item.price, '$42.00')

    // Token auth + rotation
    const tok = intake.ensureToken()
    assert.equal(intake.validateToken(`Bearer ${tok}`), true)
    assert.equal(intake.validateToken('wrong-token'), false)
    const tok2 = intake.rotateToken()
    assert.notEqual(tok, tok2)
    assert.equal(intake.validateToken(tok), false)
    assert.equal(intake.validateToken(tok2), true)

    // HTTP integration: /api/public/intake rejects missing/bad token, accepts valid Bearer token
    const stateDir = path.join(root, 'state')
    const srv = createFeatherServer({
      ...process.env, HOST: '127.0.0.1', PORT: '0', HOME: root,
      FEATHER_STATE_DIR: stateDir, FEATHER_WIKI_DIR: path.join(root, 'wiki'),
      FEATHER_PROJECTS_DIR: path.join(root, 'projects'), FEATHER_STANDBY_POOL: '0', FEATHER_VOICE: '0',
      FEATHER_LLM_GATEWAYS: '[]',
    })
    await new Promise(resolve => srv.server.listen(0, '127.0.0.1', resolve))
    const { port } = srv.server.address()
    const base = `http://127.0.0.1:${port}`
    try {
      const r401 = await fetch(`${base}/api/public/intake`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'unauthorized note' }),
      })
      assert.equal(r401.status, 401)

      const cfg = await (await fetch(`${base}/api/intake/config`)).json()
      const r200 = await fetch(`${base}/api/public/intake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
        body: JSON.stringify({ text: 'Watch Dune Part Two tonight', bucket: 'watch' }),
      })
      assert.equal(r200.status, 200)
      const body = await r200.json()
      assert.equal(body.item.bucket, 'watch')

      const listRes = await (await fetch(`${base}/api/brief?bucket=watch`)).json()
      assert.equal(listRes.counts.watch, 1)
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
