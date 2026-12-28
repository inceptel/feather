import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createFeatherServer } from '../../server/index.js'
import { killTmux, launchInTmux, tmuxCaptureText } from '../../server/tmux.js'

const require = createRequire(import.meta.url)
function loadPlaywright() {
  for (const candidate of ['playwright', '/home/user/.local/share/feather/current/node_modules/playwright']) {
    try { return require(candidate) } catch {}
  }
  throw new Error('playwright module not found')
}

function seedChat(homeDir, stateDir, projectsDir, sid) {
  const agyUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const logDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', agyUuid, '.system_generated', 'logs')
  const cwd = path.join(projectsDir, 'term-demo')
  fs.mkdirSync(logDir, { recursive: true })
  fs.mkdirSync(stateDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  fs.writeFileSync(path.join(stateDir, 'chats.json'), JSON.stringify({
    [sid]: { agent: 'agy', externalId: agyUuid, cwd, title: 'Terminal Clipboard E2E', createdAt: '2026-12-27T12:00:00Z' },
  }, null, 2))
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), JSON.stringify({
    step_index: 1, type: 'USER_INPUT', created_at: '2026-12-27T12:00:00Z', content: '<USER_REQUEST>\nhi\n</USER_REQUEST>',
  }) + '\n')
  return cwd
}

test('Playwright E2E: mobile terminal Paste (1-tap + fallback), Select & Copy, and 44px touch targets', async () => {
  const { chromium } = loadPlaywright()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-term-e2e-'))
  const stateDir = path.join(root, 'state')
  const projectsDir = path.join(root, 'projects')
  const sid = randomUUID()
  const cwd = seedChat(root, stateDir, projectsDir, sid)

  // Launch an interactive cat inside the session tmux pane so pasted text echoes straight back
  launchInTmux(sid, 'echo READY_TOKEN_ALPHA_12345; cat', cwd)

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
  try {
    browser = await chromium.launch({ headless: true })
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    const page = await mobile.newPage()
    page.setDefaultTimeout(8000)

    const errors = []
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('pageerror', err => errors.push(String(err)))

    // Controllable mock clipboard in page so we can test both 1-tap clipboard paste and denied fallback
    await page.addInitScript(() => {
      window.__clipState = { mode: 'ok', readValue: 'MOBILE_PASTE_TOKEN_777', written: [] }
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          readText: async () => {
            if (window.__clipState.mode === 'denied') throw new DOMException('Denied', 'NotAllowedError')
            if (window.__clipState.mode === 'empty') return ''
            return window.__clipState.readValue
          },
          writeText: async (text) => {
            window.__clipState.written.push(text)
          },
        },
      })
    })

    await page.goto(`${base}/#${sid}`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Chat actions' }).tap()
    await page.getByRole('button', { name: 'Terminal', exact:true }).tap()
    await page.waitForSelector('.terminal-host canvas', { timeout: 10000 })
    await page.waitForSelector('.term-key-paste', { timeout: 5000 })

    // 1. Check zero horizontal overflow and >=44x44 touch targets on all terminal keys
    const keyMetrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth
      const small = [...document.querySelectorAll('.terminal-keys button')]
        .map(b => ({ label: (b.textContent || '').trim(), r: b.getBoundingClientRect() }))
        .filter(x => x.r.width < 43.5 || x.r.height < 43.5)
        .map(x => `${x.label} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`)
      return { overflow, small }
    })
    assert.equal(keyMetrics.overflow, false, 'mobile terminal has horizontal overflow')
    assert.deepEqual(keyMetrics.small, [], `terminal keys below 44x44: ${keyMetrics.small.join(', ')}`)

    // Wait briefly for terminal websocket to attach
    await page.waitForTimeout(400)

    // 2. 1-tap Paste reads clipboard and sends straight to the tmux pane
    await page.locator('.term-key-paste').click()
    await page.locator('.terminal-toast', { hasText: 'Pasted' }).waitFor({ timeout: 3000 })
    let screen = ''
    for (let i = 0; i < 30; i++) {
      screen = tmuxCaptureText(sid, 200)
      if (screen.includes('MOBILE_PASTE_TOKEN_777')) break
      await page.waitForTimeout(100)
    }
    assert.match(screen, /MOBILE_PASTE_TOKEN_777/, '1-tap Paste did not reach tmux pane')

    // 3. Fallback Paste sheet when clipboard.readText is denied (e.g. HTTP or dismissed iOS Paste prompt)
    await page.evaluate(() => { window.__clipState.mode = 'denied' })
    await page.locator('.term-key-paste').click()
    await page.waitForSelector('.terminal-paste-input', { timeout: 3000 })
    await page.locator('.terminal-paste-input').fill('FALLBACK_PASTE_888')
    await page.locator('.terminal-paste button', { hasText: 'Send' }).click()
    assert.equal(await page.locator('.terminal-paste').count(), 0, 'paste overlay should close after Send')

    for (let i = 0; i < 30; i++) {
      screen = tmuxCaptureText(sid, 200)
      if (screen.includes('FALLBACK_PASTE_888')) break
      await page.waitForTimeout(100)
    }
    assert.match(screen, /FALLBACK_PASTE_888/, 'fallback Paste sheet did not reach tmux pane')

    // 4. Copy / Select overlay: shows tmux pane text, allows selecting substring + Copy, and Copy all
    await page.locator('.term-key-select').click()
    await page.waitForSelector('.terminal-select-text', { timeout: 5000 })
    const selectContent = await page.locator('.terminal-select-text').innerText()
    assert.match(selectContent, /READY_TOKEN_ALPHA_12345/)
    assert.match(selectContent, /FALLBACK_PASTE_888/)

    // Select a substring inside .terminal-select-text and click Copy
    await page.evaluate(() => {
      const pre = document.querySelector('.terminal-select-text')
      const node = pre.firstChild
      const idx = node.textContent.indexOf('READY_TOKEN_ALPHA_12345')
      const range = document.createRange()
      range.setStart(node, idx)
      range.setEnd(node, idx + 'READY_TOKEN_ALPHA_12345'.length)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })
    const copySelBtn = page.locator('.terminal-select-bar button', { hasText: /^Copy$/ })
    await copySelBtn.waitFor({ timeout: 3000 })
    assert.equal(await copySelBtn.isDisabled(), false, 'Copy button should be enabled when text is selected')
    await copySelBtn.click()
    await page.locator('.terminal-select-hint', { hasText: 'Copied selection' }).waitFor({ timeout: 3000 })

    // Copy all
    await page.locator('.terminal-select-bar button', { hasText: 'Copy all' }).click()
    await page.locator('.terminal-select-hint', { hasText: 'Copied all' }).waitFor({ timeout: 3000 })

    const written = await page.evaluate(() => window.__clipState.written)
    assert.equal(written[0], 'READY_TOKEN_ALPHA_12345')
    assert.match(written[1], /FALLBACK_PASTE_888/)

    // Done closes Select overlay
    await page.locator('.terminal-select-bar button', { hasText: 'Done' }).click()
    assert.equal(await page.locator('.terminal-select').count(), 0)

    // 5. Standalone #shell terminal on mobile: verify >=44px touch targets across all 3 rows + Copy/Paste buttons
    await page.goto(`${base}/?layout=desktop#shell`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.terminal-host canvas', { timeout: 10000 })
    await page.waitForSelector('.terminal-keys-tabs button', { timeout: 5000 })
    const shellMetrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth
      const small = [...document.querySelectorAll('.terminal-keys button')]
        .map(b => ({ label: (b.textContent || '').trim(), r: b.getBoundingClientRect() }))
        .filter(x => x.r.width < 43.5 || x.r.height < 43.5)
        .map(x => `${x.label} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`)
      return { overflow, small }
    })
    assert.equal(shellMetrics.overflow, false, 'mobile shell terminal has horizontal overflow')
    assert.deepEqual(shellMetrics.small, [], `shell terminal keys below 44x44: ${shellMetrics.small.join(', ')}`)

    assert.deepEqual(errors, [], `console/page errors: ${errors.join('; ')}`)
    await mobile.close()
  } finally {
    await browser?.close()
    await instance.close()
    killTmux(sid)
    fs.rmSync(root, { recursive: true, force: true })
  }
})
