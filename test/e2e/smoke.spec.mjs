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
  throw new Error('playwright module not found; install playwright or set NODE_PATH')
}

async function checkPlaces(page) {
  const tiles = await page.locator('.sidebar .nav-btn').evaluateAll(buttons => buttons.map(button => ({
    name: button.lastChild.textContent.trim(), y: button.offsetTop, w: button.offsetWidth, h: button.offsetHeight,
    overflow: button.scrollWidth - button.clientWidth,
  })))
  assert.deepEqual(tiles.map(t => t.name), ['Inbox', 'Usage', 'Wiki', 'Files', 'Jobs', 'Terminal'])
  assert.equal(new Set(tiles.map(t => t.y)).size, 1)
  assert.ok(tiles.every(t => t.w >= 44 && t.h >= 44 && t.overflow <= 1), JSON.stringify(tiles))
}

function seedAgyConversation(homeDir, stateDir, projectsDir, sid, opts = {}) {
  const agyUuid = opts.agyUuid || '88888888-8888-4888-8888-888888888888'
  const title = opts.title || 'E2E Demo Chat'
  const logDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', agyUuid, '.system_generated', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  fs.mkdirSync(stateDir, { recursive: true })
  const readmePath = path.join(projectsDir, 'demo', 'README.md')
  fs.mkdirSync(path.dirname(readmePath), { recursive: true })
  fs.writeFileSync(readmePath, '# Demo\nHello from E2E\n')

  const chatsPath = path.join(stateDir, 'chats.json')
  const existing = fs.existsSync(chatsPath) ? JSON.parse(fs.readFileSync(chatsPath, 'utf8')) : {}
  existing[sid] = { agent: 'agy', externalId: agyUuid, cwd: path.join(projectsDir, 'demo'), title, createdAt: opts.createdAt || '2026-11-29T12:00:00Z' }
  fs.writeFileSync(chatsPath, JSON.stringify(existing, null, 2))

  const lines = opts.lines || [
    { step_index: 1, type: 'USER_INPUT', created_at: '2026-11-29T12:00:00Z', content: '<USER_REQUEST>\nRun checks and summarize\n</USER_REQUEST>' },
    {
      step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-11-29T12:00:01Z', content: '',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: 'npm test', WaitMsBeforeAsync: 5000, toolSummary: 'Run unit test suite' } },
        { name: 'read_file', args: { Path: readmePath, StartLine: 1, EndLine: 40 } },
        { name: 'update_steps', args: { steps: [{ title: 'Build frontend', status: 'done' }, { title: 'Run tests', status: 'in_progress' }] } },
      ],
    },
    { step_index: 3, type: 'GENERIC', created_at: '2026-11-29T12:00:02Z', content: 'Created At: 2026-11-29T12:00:02Z\nCompleted At: 2026-11-29T12:00:02Z\nCommand exited with code 0.\n\nCommand output:\n37 passing\n' },
    { step_index: 4, type: 'GENERIC', created_at: '2026-11-29T12:00:03Z', content: 'Created At: 2026-11-29T12:00:03Z\n# Demo\nHello from E2E' },
    { step_index: 5, type: 'GENERIC', created_at: '2026-11-29T12:00:04Z', content: 'OK' },
    {
      step_index: 6, type: 'PLANNER_RESPONSE', created_at: '2026-11-29T12:00:05Z', tool_calls: [],
      content: [
        'All checks passed (`$E = mc^2$`).',
        '',
        '```js',
        'export function answer() { return 42 }',
        '```',
        '',
        '```txt',
        ...Array.from({ length: 30 }, (_, i) => `log line ${i + 1}`),
        '```',
        '',
        '| Service | Port | Owner | Health | Latency | Notes |',
        '| --- | --- | --- | --- | --- | --- |',
        '| feather-v3 | 4875 | v3 | ok | 12ms | Isolated E2E smoke test row |',
      ].join('\n'),
    },
    { step_index: 7, type: 'USER_INPUT', created_at: '2026-11-29T12:00:06Z', content: '<USER_REQUEST>\n[feather-sidecar 11111111-1111-4111-8111-111111111111 1 codex-astra] "Looks solid."\n</USER_REQUEST>' },
    { step_index: 8, type: 'USER_INPUT', created_at: '2026-11-29T12:00:07Z', content: '<USER_REQUEST>\n[Feather autopilot · iteration 2]\nContinue checking the build.\n</USER_REQUEST>' },
    { step_index: 9, type: 'PLANNER_RESPONSE', created_at: '2026-11-29T12:00:08Z', tool_calls: [], content: 'Done and verified.' },
  ]
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  return readmePath
}

test('Playwright E2E: desktop + mobile rendering, AGY tool cards, collapsible notices, tables, hljs/math, rename, terminal', async () => {
  const { chromium } = loadPlaywright()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-e2e-'))
  const stateDir = path.join(root, 'state')
  const projectsDir = path.join(root, 'projects')
  const sid = '99999999-9999-4999-8999-999999999999'
  const sid2 = '77777777-7777-4777-8777-777777777777'
  seedAgyConversation(root, stateDir, projectsDir, sid)
  seedAgyConversation(root, stateDir, projectsDir, sid2, {
    agyUuid: '66666666-6666-4666-8666-666666666666',
    title: 'Second Chat Beta',
    createdAt: '2026-11-29T12:05:00Z',
    lines: [
      { step_index: 1, type: 'USER_INPUT', created_at: '2026-11-29T12:05:00Z', content: '<USER_REQUEST>\nHello from beta chat\n</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-11-29T12:05:01Z', tool_calls: [], content: 'UNIQUE_BETA_REPLY_98765' },
    ],
  })

  const instance = createFeatherServer({
    ...process.env, HOST: '127.0.0.1', PORT: '0', HOME: root,
    FEATHER_STATE_DIR: stateDir, FEATHER_WIKI_DIR: path.join(root, 'wiki'),
    FEATHER_PROJECTS_DIR: projectsDir, FEATHER_REAP_OWNED_ONLY: '1',
    FEATHER_STANDBY_POOL: '0',
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const { port } = instance.server.address()
  const base = `http://127.0.0.1:${port}`

  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // 1. Desktop (1280x800)
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await desktop.newPage()
    page.setDefaultTimeout(5000)
    const desktopErrors = []
    let expectNetworkError = false
    page.on('console', m => {
      if (m.type() !== 'error') return
      if (expectNetworkError && /net::ERR_FAILED/.test(m.text())) return
      desktopErrors.push(m.text())
    })
    page.on('pageerror', err => desktopErrors.push(String(err)))

    await page.goto(`${base}/#${sid}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.chat-column', { timeout: 10000 })
    await page.waitForSelector('.activity-group', { timeout: 10000 })

    // Zero horizontal overflow
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    assert.equal(desktopOverflow, false, 'desktop has horizontal overflow')

    // Collapsible notices (sidecar + autopilot)
    const notices = page.locator('.agent-notice')
    assert.ok((await notices.count()) >= 2, 'expected >= 2 collapsed .agent-notice elements')
    assert.equal(await notices.first().getAttribute('open'), null, 'agent-notice should start collapsed')
    await notices.first().locator('summary').click()
    assert.notEqual(await notices.first().getAttribute('open'), null, 'agent-notice should expand on click')

    // Grouped Activity + polished AGY tool cards (no raw JSON WaitMsBeforeAsync)
    const group = page.locator('.activity-group').first()
    await group.locator('summary.activity-summary').click()
    await page.waitForSelector('.tool-card', { timeout: 5000 })
    // Expand the Bash (run_command) card and update_steps card
    await group.locator('.tool-card summary').nth(0).click()
    await page.waitForSelector('.tool-cmd', { timeout: 5000 })
    const bashCmd = await page.locator('.tool-cmd').first().innerText()
    assert.match(bashCmd, /\$\s+npm test/)
    const exitBadge = await page.locator('.tool-exit-badge.ok').first().innerText()
    assert.match(exitBadge, /exit 0/)
    await group.locator('.tool-card summary').nth(1).click()
    await group.locator('.tool-card summary').nth(2).click()
    await page.waitForSelector('.tool-steps', { timeout: 5000 })
    const groupText = await group.innerText()
    assert.equal(groupText.includes('WaitMsBeforeAsync'), false, 'raw AGY JSON WaitMsBeforeAsync leaked into tool card')
    assert.match(await page.locator('.tool-steps').first().innerText(), /Build frontend/)
    assert.match(await page.locator('.tool-file-link').first().innerText(), /README\.md\s*·\s*L1–40/)

    // Syntax highlighting (hljs) + KaTeX math + collapsible >=25-line code blocks (PR #3) + page title (PR #11)
    assert.ok((await page.locator('.hljs-keyword').count()) >= 1, 'hljs syntax tokens missing')
    assert.ok((await page.locator('.katex').count()) >= 1, 'KaTeX math rendering missing')
    await page.waitForFunction(() => document.title === 'E2E Demo Chat', { timeout: 5000 })
    assert.equal(await page.title(), 'E2E Demo Chat', 'document.title should follow open chat title')
    await page.waitForSelector('.code-expand-btn', { timeout: 5000 })
    assert.equal(await page.locator('.markdown pre.code-collapsed').count(), 1, 'long >=25-line code block should start collapsed')
    await page.locator('.code-expand-btn').first().click()
    assert.equal(await page.locator('.markdown pre.code-collapsed').count(), 0, 'long code block should expand on click')
    assert.match(await page.locator('.code-expand-btn').first().innerText(), /Collapse code/)

    // Smart Markdown table wrapper + expand modal + Escape close
    await page.waitForSelector('.md-table-frame', { timeout: 5000 })
    await page.locator('.md-table-expand').first().click()
    await page.waitForSelector('.md-table-modal', { timeout: 5000 })
    await page.keyboard.press('Escape')
    await page.locator('.md-table-modal').waitFor({ state: 'detached', timeout: 2000 })

    // Overflow Rename modal opens pre-filled and closes on Escape
    await page.locator('button[aria-label="Chat actions"]').click()
    await page.getByRole('button', { name: /Rename chat/i }).click()
    await page.waitForSelector('.modal-box input', { timeout: 5000 })
    const prefill = await page.locator('.modal-box input').inputValue()
    assert.equal(prefill, 'E2E Demo Chat', 'rename modal input should be prefilled with current title')
    await page.keyboard.press('Escape')
    await page.locator('.modal-box').waitFor({ state: 'detached', timeout: 2000 })

    // A long-lived tab should pick up upgrades when the agent menu reopens.
    let version = '1.0'
    await page.route('**/api/agents', route => route.fulfill({ json: {
      agents: [{ id: 'codex', label: `Codex codex-cli ${version}`, available: true, color: 'purple' }],
      defaultAgent: 'codex',
    } }))
    const chooser = page.getByRole('button', { name: 'New', exact: true })
    for (version of ['1.0', '1.1']) {
      await chooser.click()
      await page.getByRole('menuitem', { name: `Codex v${version}` }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'detached' })
    }
    await page.unroute('**/api/agents')

    // When a browser blocks popups, start here and preserve early typing.
    await page.evaluate(() => { window.savedOpen = window.open; window.open = () => null })
    // Regression (BUG #1): keys typed right after picking an agent, before the composer mounts, land in the new draft
    await page.locator('.sidebar .nav-btn', { hasText: 'Inbox' }).click()
    await page.route('**/api/chats', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      await new Promise(r => setTimeout(r, 600))
      await route.fulfill({ json: { id: sid, cwd: projectsDir, agent: 'agy', title: 'E2E Demo Chat', status: 'ready' } })
    })
    await page.locator('.sidebar .new-btn').click()
    await page.getByRole('menuitem').first().click()
    await page.keyboard.type('STARTUP_DRAFT_12345', { delay: 30 })
    await page.waitForSelector('.composer-input', { timeout: 5000 })
    await page.waitForFunction(() => document.activeElement?.classList.contains('composer-input'))
    assert.equal(await page.locator('.composer-input').inputValue(), 'STARTUP_DRAFT_12345', 'keys typed while the chat was starting were lost')
    await page.keyboard.type('_MORE')
    assert.equal(await page.locator('.composer-input').inputValue(), 'STARTUP_DRAFT_12345_MORE')
    await page.locator('.composer-input').fill('')
    await page.unroute('**/api/chats')
    await page.evaluate(() => { window.open = window.savedOpen; delete window.savedOpen })

    // Regression: switching chats clears stale previous-chat messages immediately, shows error + Retry on failure, and recovers + caches
    await page.locator('.sidebar .chat-row', { hasText: 'E2E Demo Chat' }).click()
    await page.locator('.chat-column', { hasText: 'Done and verified.' }).waitFor({ timeout: 5000 })
    let failBeta = true
    expectNetworkError = true
    await page.route(`**/api/sessions/${sid2}/messages*`, async route => {
      if (failBeta) return route.abort('failed')
      return route.continue()
    })
    await page.locator('.sidebar .chat-row', { hasText: 'Second Chat Beta' }).click()
    await page.waitForFunction(() => document.title === 'Second Chat Beta', { timeout: 5000 })
    // Must NEVER keep showing Chat A's contents under Chat B's title
    await page.locator('.load-error-banner').waitFor({ timeout: 5000 })
    assert.equal(await page.locator('.chat-column', { hasText: 'Done and verified.' }).count(), 0, 'stale Chat A messages remained visible under Chat B title')
    failBeta = false
    await page.locator('.load-error-banner button', { hasText: 'Retry' }).click()
    await page.locator('.chat-column', { hasText: 'UNIQUE_BETA_REPLY_98765' }).waitFor({ timeout: 5000 })
    assert.equal(await page.locator('.load-error-banner').count(), 0)
    // Now simulate going offline and switching back to Chat B: cached Chat B content renders immediately
    await page.locator('.sidebar .chat-row', { hasText: 'E2E Demo Chat' }).click()
    await page.locator('.chat-column', { hasText: 'Done and verified.' }).waitFor({ timeout: 5000 })
    failBeta = true
    await page.locator('.sidebar .chat-row', { hasText: 'Second Chat Beta' }).click()
    await page.locator('.chat-column', { hasText: 'UNIQUE_BETA_REPLY_98765' }).waitFor({ timeout: 5000 })
    await page.locator('.load-error-banner', { hasText: /Offline — showing cached messages/ }).waitFor({ timeout: 5000 })
    await page.unroute(`**/api/sessions/${sid2}/messages*`)
    expectNetworkError = false

    // All six places fit in the 300px sidebar. Terminal opens its own route.
    await checkPlaces(page)
    await page.locator('.sidebar .nav-btn', { hasText: 'Terminal' }).click()
    await page.waitForSelector('.terminal-host', { timeout: 10000 })
    assert.equal(page.url().endsWith('#shell'), true, 'clicking Terminal should navigate to #shell')

    // Desktop sidebar collapses via Menu button, in-sidebar collapse button, and Cmd/Ctrl+B (outside terminal)
    await page.locator('[data-testid="sidebar-collapse-btn"]').click()
    await page.waitForSelector('.sidebar.collapsed', { timeout: 5000 })
    await page.locator('button[aria-label="Menu"]').click()
    assert.equal(await page.locator('.sidebar.collapsed').count(), 0)
    await page.locator('.sidebar .nav-btn', { hasText: 'Inbox' }).click()
    await page.keyboard.press('Control+b')
    await page.waitForSelector('.sidebar.collapsed', { timeout: 5000 })
    await page.keyboard.press('Control+b')
    assert.equal(await page.locator('.sidebar.collapsed').count(), 0)

    assert.deepEqual(desktopErrors, [], `desktop console/page errors: ${desktopErrors.join('; ')}`)
    await desktop.close()

    // 2. Mobile (390x844)
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    const mpage = await mobile.newPage()
    mpage.setDefaultTimeout(5000)
    const mobileErrors = []
    mpage.on('console', m => { if (m.type() === 'error') mobileErrors.push(m.text()) })
    mpage.on('pageerror', err => mobileErrors.push(String(err)))

    await mpage.goto(`${base}/?layout=desktop#${sid}`, { waitUntil: 'domcontentloaded' })
    await mpage.waitForSelector('.chat-column', { timeout: 10000 })
    await mpage.waitForSelector('.composer-input', { timeout: 10000 })

    const mobileMetrics = await mpage.evaluate(() => {
      const ta = document.querySelector('.composer-input')
      const taRect = ta ? ta.getBoundingClientRect() : null
      return {
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        taHeight: taRect ? Math.round(taRect.height) : 0,
      }
    })
    assert.equal(mobileMetrics.overflow, false, 'mobile has horizontal overflow')
    assert.ok(mobileMetrics.taHeight > 0 && mobileMetrics.taHeight <= 56, `mobile composer should be single-line, got height=${mobileMetrics.taHeight}`)

    // Sent history popover (↑) items must not shrink vertically when overflowing
    await mpage.evaluate(() => {
      localStorage.setItem('feather3-input-history', JSON.stringify(Array.from({ length: 18 }, (_, i) => `History entry #${i + 1} with longer text`)))
    })
    await mpage.locator('button[aria-label="Sent message history"]').click()
    await mpage.waitForSelector('.history-popover .history-item', { timeout: 5000 })
    const histMetrics = await mpage.evaluate(() => {
      const pop = document.querySelector('.history-popover')
      const items = [...document.querySelectorAll('.history-item')]
      return {
        count: items.length,
        minHeight: Math.min(...items.map(el => el.getBoundingClientRect().height)),
        scrollable: pop ? pop.scrollHeight > pop.clientHeight : false,
      }
    })
    assert.equal(histMetrics.count, 18)
    assert.ok(histMetrics.minHeight >= 43.5, `history items crushed vertically: minHeight=${histMetrics.minHeight}`)
    assert.equal(histMetrics.scrollable, true, 'history popover should scroll when overflowing')
    await mpage.locator('button[aria-label="Sent message history"]').click()

    // BUG #6: Folder opens the chat folder and keeps it (also after a reload).
    const demoDir = path.join(projectsDir, 'demo')
    fs.mkdirSync(path.join(demoDir, 'only-in-demo'), { recursive: true })
    await mpage.locator('.pill', { hasText: 'Folder' }).click()
    await mpage.waitForSelector('.breadcrumbs')
    await mpage.locator('.chat-row-title', { hasText: 'only-in-demo' }).waitFor()
    assert.equal(decodeURIComponent(new URL(mpage.url()).hash), `#files?dir=${demoDir}`)
    await mpage.waitForTimeout(300)
    assert.equal(await mpage.locator('.breadcrumbs .crumb').last().innerText(), 'demo', 'Folder must stay in the chat folder')
    await mpage.reload({ waitUntil: 'domcontentloaded' })
    await mpage.locator('.chat-row-title', { hasText: 'only-in-demo' }).waitFor()

    // BUG #5: every button on Files and Costs is a 44x44 touch target on mobile.
    const smallTargets = () => mpage.evaluate(() => [...document.querySelectorAll('.app-main button, main button, .scroll-body button')]
      .map(b => ({ label: (b.textContent || '').trim().slice(0, 20), r: b.getBoundingClientRect() }))
      .filter(x => x.r.width > 0 && (x.r.width < 43.5 || x.r.height < 43.5))
      .map(x => `${x.label} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`))
    assert.ok((await mpage.locator('.scroll-body button').count()) > 3)
    assert.deepEqual(await smallTargets(), [], 'Files view has touch targets under 44px')
    await mpage.goto(`${base}/?layout=desktop#costs`, { waitUntil: 'domcontentloaded' })
    await mpage.locator('.pill', { hasText: 'Last 24 hours' }).waitFor()
    assert.deepEqual(await smallTargets(), [], 'Costs view has touch targets under 44px')

    // The Wiki editor is also where scratch notes and preferences are edited.
    const wiki = path.join(root, 'wiki')
    fs.mkdirSync(wiki, { recursive: true })
    for (const name of ['Home.md', 'SCRATCHPAD.md', 'PREFS.md', 'memory_summary.md']) fs.writeFileSync(path.join(wiki, name), '# ' + name)
    await mpage.goto(`${base}/?layout=desktop#wiki`, { waitUntil: 'domcontentloaded' })
    for (const name of ['SCRATCHPAD.md', 'PREFS.md', 'memory_summary.md']) {
      await mpage.locator('select.search-input').selectOption(name)
      await mpage.locator('.markdown h1', { hasText: name }).waitFor()
      await mpage.getByRole('button', { name: 'Edit', exact: true }).click()
      const editor = mpage.locator('textarea.composer-textarea')
      assert.equal(await editor.inputValue(), '# ' + name)
      assert.deepEqual(await smallTargets(), [], 'Wiki editor has touch targets under 44px')
      await editor.fill('Edited ' + name)
      await mpage.getByRole('button', { name: 'Save', exact: true }).click()
      await mpage.locator('.markdown', { hasText: 'Edited ' + name }).waitFor()
      assert.equal(fs.readFileSync(path.join(wiki, name), 'utf8').trim(), 'Edited ' + name)
    }

    await mpage.goto(`${base}/?layout=desktop#${sid}`, { waitUntil: 'domcontentloaded' })
    await mpage.waitForSelector('.composer-input', { timeout: 10000 })

    // Computer layout also shows all six places directly in the phone drawer.
    await mpage.locator('button[aria-label="Menu"]').click()
    await mpage.waitForSelector('.sidebar.open', { timeout: 5000 })
    await checkPlaces(mpage)

    assert.deepEqual(mobileErrors, [], `mobile console/page errors: ${mobileErrors.join('; ')}`)
    await mobile.close()
  } finally {
    await browser?.close()
    await instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
