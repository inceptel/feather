import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createFeatherServer } from '../../server/index.js'

const require = createRequire(import.meta.url)
function loadPlaywright() {
  for (const candidate of ['playwright', '/home/user/.local/share/feather/current/node_modules/playwright']) {
    try { return require(candidate) } catch {}
  }
  throw new Error('playwright module not found')
}

test('Playwright E2E: screenshot bug button works anywhere on phone viewport and creates separate bug chat + Inbox card', async () => {
  const { chromium } = loadPlaywright()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-bug-e2e-'))
  const stateDir = path.join(root, 'state')
  const projectsDir = path.join(root, 'projects')
  const sid = '99999999-9999-4999-8999-999999999999'
  const agyUuid = '88888888-8888-4888-8888-888888888888'
  const logDir = path.join(root, '.gemini', 'antigravity-cli', 'brain', agyUuid, '.system_generated', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  fs.mkdirSync(stateDir, { recursive: true })
  fs.mkdirSync(path.join(projectsDir, 'demo'), { recursive: true })
  fs.writeFileSync(path.join(stateDir, 'chats.json'), JSON.stringify({
    [sid]: { agent: 'agy', externalId: agyUuid, cwd: path.join(projectsDir, 'demo'), title: 'Active Work Chat', createdAt: '2026-12-16T01:00:00Z' },
  }, null, 2))
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), [
    { step_index: 1, type: 'USER_INPUT', created_at: '2026-12-16T01:00:00Z', content: '<USER_REQUEST>\nHello\n</USER_REQUEST>' },
    { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-16T01:00:01Z', tool_calls: [], content: 'Working fine.' },
  ].map(l => JSON.stringify(l)).join('\n') + '\n')

  const instance = createFeatherServer({
    ...process.env, HOST: '127.0.0.1', PORT: '0', HOME: root,
    FEATHER_STATE_DIR: stateDir, FEATHER_WIKI_DIR: path.join(root, 'wiki'),
    FEATHER_PROJECTS_DIR: projectsDir, FEATHER_REAP_OWNED_ONLY: '1',
    FEATHER_STANDBY_POOL: '0', FEATHER_VOICE: '0',
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const { port } = instance.server.address()
  const base = `http://127.0.0.1:${port}`

  let browser
  let createdBugChatId = null
  try {
    // Reject screenshot paths outside uploadsDir
    const badRes = await fetch(`${base}/api/bugs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'escape', screenshotPath: '/etc/passwd' }),
    })
    assert.equal(badRes.status, 400)

    browser = await chromium.launch({ headless: true })
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    const page = await mobile.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))

    // Verify screenshot button is visible and >=44x44 on Inbox, Brief, and Chat with zero horizontal overflow
    for (const hash of ['', '#brief', `#${sid}`]) {
      await page.goto(`${base}/${hash}`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('button[aria-label="Screenshot bug report"]')
      const metrics = await page.evaluate(() => {
        const btn = document.querySelector('button[aria-label="Screenshot bug report"]')
        const r = btn.getBoundingClientRect()
        return {
          w: r.width,
          h: r.height,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        }
      })
      assert.ok(metrics.w >= 43.5 && metrics.h >= 43.5, `bug button too small on ${hash || 'inbox'}: ${metrics.w}x${metrics.h}`)
      assert.equal(metrics.overflow, false, `horizontal overflow on ${hash || 'inbox'}`)
    }

    // Click screenshot button from Chat view -> auto-captures screenshot and opens modal
    await page.locator('button[aria-label="Screenshot bug report"]').click()
    await page.waitForSelector('.bug-modal', { timeout: 10000 })
    await page.waitForSelector('.bug-shot-img', { timeout: 10000 })

    const imgDims = await page.evaluate(() => {
      const img = document.querySelector('.bug-shot-img')
      return img ? { complete: img.complete, w: img.naturalWidth, h: img.naturalHeight } : null
    })
    assert.ok(imgDims && imgDims.w > 0 && imgDims.h > 0, `expected real captured screenshot image, got ${JSON.stringify(imgDims)}`)

    // Enter bug note and file it
    await page.locator('.bug-note').fill('Header spacing looks off on phone')
    const [bugResp] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/bugs') && r.request().method() === 'POST'),
      page.locator('.bug-modal button', { hasText: 'File Bug' }).click(),
    ])
    assert.equal(bugResp.status(), 200)
    const filed = await bugResp.json()
    assert.equal(filed.ok, true)
    assert.ok(filed.session?.id && filed.session.id !== sid, 'must create a new separate bug chat')
    createdBugChatId = filed.session.id
    assert.equal(filed.card?.sessionId, createdBugChatId)
    assert.equal(filed.card?.attachments?.[0]?.type, 'image')

    // Toast appears with Open chat & Inbox buttons
    await page.waitForSelector('.bug-toast', { timeout: 5000 })

    // Verify uploaded screenshot exists and is served in Inbox view
    const inboxRes = await (await fetch(`${base}/api/inbox`)).json()
    const bugCard = inboxRes.cards.find(c => c.sessionId === createdBugChatId)
    assert.ok(bugCard, 'bug card must exist in active Inbox')
    assert.equal(bugCard.headline, 'Bug: Header spacing looks off on phone')
    assert.equal(bugCard.attachments?.length, 1)

    // Jump to Inbox from toast and confirm screenshot renders on the card
    await page.locator('.bug-toast button', { hasText: 'Inbox' }).click()
    await page.waitForSelector('.imsg-row', { timeout: 10000 })
    await page.locator('.imsg-row', { hasText: 'Bug: Header spacing looks off on phone' }).click()
    await page.waitForSelector('.imsg-rich-img', { timeout: 10000 })

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`)
    await mobile.close()
  } finally {
    if (createdBugChatId) {
      try { instance.services.chats.deleteChat(createdBugChatId) } catch {}
    }
    await browser?.close()
    await instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
