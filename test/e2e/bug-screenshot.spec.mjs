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

test('Playwright E2E: reporting a bug captures the phone screen under the menu and creates separate bug chat + Inbox card', async () => {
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

    const button = name => page.getByRole('button',{name,exact:true})
    for (const hash of ['', '#inbox', '#'+sid]) {
      await page.goto(base+'/'+hash, { waitUntil: 'domcontentloaded' })
      assert.equal(await button('Screenshot bug report').count(),0)
      const snoozed = page.getByRole('tab',{name:/Snoozed/})
      if (hash==='#inbox') await snoozed.tap()
      await button(hash==='#'+sid?'Chat actions':'More').tap()
      const report = button('Report a bug')
      const metrics = await report.evaluate(btn => ({
        w:btn.offsetWidth, h:btn.offsetHeight, overflow:document.documentElement.scrollWidth>innerWidth,
      }))
      assert.ok(metrics.w>=44 && metrics.h>=44)
      assert.equal(metrics.overflow,false)
      await report.tap()
      await page.locator('.bug-shot-img').waitFor()
      assert.equal(new URL(page.url()).hash, hash || '#chats')
      if (hash==='#inbox') assert.equal(await snoozed.getAttribute('aria-selected'),'true')
      assert.equal(await page.locator('dialog[open]').count(),0)
      if (hash!=='#'+sid) await page.locator('.bug-modal button[aria-label="Close"]').click()
    }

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
    assert.equal(bugResp.status(), 200, bugResp.ok() ? undefined : (await bugResp.json()).error)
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

    // Verify Inbox reply bar accepts pasted images directly (ClipboardEvent) AND via + -> Paste from clipboard (iOS PWA path)
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await page.evaluate((b64) => {
      const el = document.querySelector('.imsg-bar-input')
      el.focus()
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'inbox-shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, pngB64)
    await page.waitForFunction(() => document.querySelector('.imsg-bar-input')?.value?.includes('[Attached image:'), { timeout: 5000 })

    // Test + -> Paste from clipboard button (Async Clipboard API path for iOS PWA) in Inbox and Chat
    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          read: async () => [{
            types: ['image/png'],
            getType: async () => new Blob([bytes], { type: 'image/png' }),
          }],
        },
      })
    }, pngB64)
    await page.locator('.imsg-bar-input').fill('')
    await page.locator('.imsg-bar button[aria-label="Attach or paste files"]').click()
    await page.locator('.attach-menu button', { hasText: 'Paste from clipboard' }).click()
    await page.waitForFunction(() => document.querySelector('.imsg-bar-input')?.value?.includes('[Attached image:'), { timeout: 5000 })

    await page.goto(`${base}/#${sid}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.composer-input', { timeout: 10000 })
    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          read: async () => [{
            types: ['image/png'],
            getType: async () => new Blob([bytes], { type: 'image/png' }),
          }],
        },
      })
    }, pngB64)
    await page.locator('.composer button[aria-label="Attach or paste files"]').click()
    await page.locator('.attach-menu button', { hasText: 'Paste from clipboard' }).click()
    await page.waitForSelector('.attach-chip', { timeout: 5000 })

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
