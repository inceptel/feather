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

function writeSvg(filePath, color, label) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
    <rect width="640" height="360" fill="${color}" rx="18"/>
    <text x="320" y="190" fill="#ffffff" font-family="sans-serif" font-size="36" font-weight="bold" text-anchor="middle">${label}</text>
  </svg>`
  fs.writeFileSync(filePath, svg)
}

// 1x1 solid PNG generator (valid PNG bytes with given RGB color)
function writePng(filePath, r, g, b) {
  // Minimal valid 1x1 PNG via precomputed base64 templates for distinct colors
  const b64 = r > 150
    ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    : g > 150
      ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=='
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, Buffer.from(b64, 'base64'))
}

test('Playwright E2E: inline collapsible images, Read tool surfacing, multi-image carousel, Lightbox nav, broken-image suppression', async () => {
  const { chromium } = loadPlaywright()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-img-e2e-'))
  const stateDir = path.join(root, 'state')
  const projectsDir = path.join(root, 'projects')
  const demoDir = path.join(projectsDir, 'demo')
  const sid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const agyUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

  const userAttach = path.join(demoDir, 'user-attach.png')
  const readImg = path.join(demoDir, 'read-inspected.png')
  const deletedRead1 = path.join(demoDir, 'v28_front.png')
  const deletedRead2 = path.join(demoDir, 'v28_profile.png')
  const fallbackSnap1 = path.join(root, '.gemini', 'antigravity-cli', 'brain', agyUuid, '.tempmediaStorage', 'media_snap1.png')
  const fallbackSnap2 = path.join(root, '.gemini', 'antigravity-cli', 'brain', agyUuid, '.tempmediaStorage', 'media_snap2.png')
  const deletedNoFallback = path.join(demoDir, 'deleted-no-fallback.png')
  const singleSvg = path.join(demoDir, 'single-hero.svg')
  const gen1 = path.join(demoDir, 'gen-1.svg')
  const gen2 = path.join(demoDir, 'gen-2.svg')
  const gen3 = path.join(demoDir, 'gen-3.svg')
  const missingImg = path.join(demoDir, 'does-not-exist-99999.png')
  const missingImg2 = path.join(demoDir, 'does-not-exist-99998.png')

  writePng(userAttach, 220, 60, 60)
  writePng(readImg, 40, 190, 90)
  writePng(fallbackSnap1, 60, 120, 220)
  writePng(fallbackSnap2, 220, 140, 40)
  writeSvg(singleSvg, '#2b6cb0', 'Single Hero Image')
  writeSvg(gen1, '#805ad5', 'Carousel Slide 1')
  writeSvg(gen2, '#38a169', 'Carousel Slide 2')
  writeSvg(gen3, '#dd6b20', 'Carousel Slide 3')

  const logDir = path.join(root, '.gemini', 'antigravity-cli', 'brain', agyUuid, '.system_generated', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  fs.mkdirSync(stateDir, { recursive: true })
  fs.writeFileSync(path.join(stateDir, 'chats.json'), JSON.stringify({
    [sid]: { agent: 'agy', externalId: agyUuid, cwd: demoDir, title: 'Image Gallery E2E', createdAt: '2026-12-19T12:00:00Z' },
  }, null, 2))

  const lines = [
    {
      step_index: 1, type: 'USER_INPUT', created_at: '2026-12-19T12:00:00Z',
      content: `<USER_REQUEST>\n[Attached image: ${userAttach}]\nInspect the images and generate 3 variations.\n</USER_REQUEST>`,
    },
    {
      step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T12:00:01Z', content: '',
      tool_calls: [
        { name: 'default_api:read_file', args: { Path: readImg } },
      ],
    },
    { step_index: 3, type: 'GENERIC', created_at: '2026-12-19T12:00:02Z', content: 'Loaded image.' },
    {
      step_index: 4, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T12:00:03Z', tool_calls: [],
      content: `I inspected the image above. Here is a single linked preview: [single-hero.svg](file://${singleSvg})`,
    },
    {
      step_index: 5, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T12:00:04Z', tool_calls: [],
      content: [
        'Here are 3 generated variations:',
        `- [Variant 1](${gen1})`,
        `- \`${gen2}\``,
        `- ${gen3}`,
      ].join('\n'),
    },
    {
      step_index: 6, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T22:09:44Z', content: '',
      tool_calls: [
        { name: 'read_file', args: { Path: deletedRead1 } },
        { name: 'read_file', args: { Path: deletedRead2 } },
      ],
    },
    {
      step_index: 7, type: 'GENERIC', created_at: '2026-12-19T22:09:55Z',
      content: 'Showing binary file of type image/png (MediaResolution=high)',
      media: [{ mime_type: 'image/png', uri: fallbackSnap1 }],
    },
    {
      step_index: 8, type: 'GENERIC', created_at: '2026-12-19T22:09:56Z',
      content: 'Showing binary file of type image/png (MediaResolution=high)',
      media: [{ mime_type: 'image/png', uri: fallbackSnap2 }],
    },
    {
      step_index: 9, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T22:10:00Z', tool_calls: [],
      content: 'Verified deleted V2.8 reads above via agy media snapshots.',
    },
    {
      step_index: 10, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T22:10:05Z', content: '',
      tool_calls: [
        { name: 'read_file', args: { Path: deletedNoFallback } },
      ],
    },
    {
      step_index: 11, type: 'GENERIC', created_at: '2026-12-19T22:10:06Z',
      content: 'Showing binary file of type image/png (MediaResolution=high)',
    },
    {
      step_index: 12, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T22:10:10Z', tool_calls: [],
      content: `Hypothetical missing carousel should vanish cleanly without Show errors: [missing1.png](${missingImg}) [missing2.png](${missingImg2})`,
    },
  ]
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n')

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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const errors = []
    page.on('pageerror', err => errors.push(err.message))

    await page.goto(`${base}/#${sid}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="image-gallery"]')

    // Wait for missing image 404 onError to prune broken-only galleries cleanly (without any Stale read from <Show> error)
    // 5 visible galleries: (1) user attachment, (2) Read tool under collapsed Activity, (3) single linked SVG,
    // (4) 3-image carousel, (5) 2-image deleted-on-disk Read carousel recovered via agy .tempmediaStorage media snapshots
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="image-gallery"]').length === 5, { timeout: 5000 })
    const galleries = page.locator('[data-testid="image-gallery"]')
    assert.equal(await galleries.count(), 5)

    // Verify deleted-on-disk Read carousel recovered both slides via agy media fallback (no stage-vs-thumb race!)
    const recoveredGal = galleries.nth(4)
    await page.waitForFunction(() => {
      const gal = document.querySelectorAll('[data-testid="image-gallery"]')[4]
      const img = gal?.querySelector('.img-gal-img')
      return Boolean(img && img.complete && img.naturalWidth > 0 && img.getAttribute('src')?.includes('media_snap1.png'))
    }, { timeout: 5000 })
    assert.match(await recoveredGal.locator('.img-gal-counter').textContent(), /1 \/ 2/)
    // Wait for the previous resize before clicking the next control. On a
    // moving target Playwright can retry with scrollIntoView({block:'end'}),
    // scrolling the chat up and deliberately leaving follow mode.
    async function clickWhileFollowing(control) {
      await page.waitForFunction(() => {
        const feed = document.querySelector('.msg-wrap > .scroll-body')
        return feed && feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 2
      }, null, { timeout: 5000 })
      await control.click()
    }
    await clickWhileFollowing(recoveredGal.locator('.img-gal-next'))
    await page.waitForFunction(() => {
      const gal = document.querySelectorAll('[data-testid="image-gallery"]')[4]
      const img = gal?.querySelector('.img-gal-img')
      return Boolean(img && img.complete && img.naturalWidth > 0 && img.getAttribute('src')?.includes('media_snap2.png'))
    }, { timeout: 5000 })

    // Expand deleted-on-disk Read ToolBlock (with media snapshot) -> renders recovered fallback image instead of broken icon
    const secondActivity = page.locator('.activity-wrap').nth(1)
    await clickWhileFollowing(secondActivity.locator('summary.activity-summary'))
    await clickWhileFollowing(secondActivity.locator('.tool-card summary').first())
    await page.waitForFunction(() => {
      const act = document.querySelectorAll('.activity-wrap')[1]
      const img = act?.querySelector('.tool-card img.msg-img')
      return Boolean(img && img.complete && img.naturalWidth > 0 && img.getAttribute('src')?.includes('media_snap1.png'))
    }, { timeout: 5000 })
    await clickWhileFollowing(secondActivity.locator('summary.activity-summary'))

    // Expand deleted-on-disk Read ToolBlock (WITHOUT fallback) -> shows clean unavailable notice, not broken img
    const thirdActivity = page.locator('.activity-wrap').nth(2)
    await clickWhileFollowing(thirdActivity.locator('summary.activity-summary'))
    await clickWhileFollowing(thirdActivity.locator('.tool-card summary').first())
    await thirdActivity.locator('[data-testid="tool-img-unavailable"]').waitFor({ state: 'visible', timeout: 5000 })
    await clickWhileFollowing(thirdActivity.locator('summary.activity-summary'))

    // Verify chat stays pinned at the bottom after images finish loading (never stranded on carousel)
    // The page corrects its position as the next frame is drawn, so let it settle first.
    await page.waitForTimeout(300)
    const bottomGap = await page.evaluate(() => {
      const el = document.querySelector('.scroll-body')
      return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 999
    })
    assert.ok(bottomGap < 40, `Expected chat pinned near bottom after image load, got ${bottomGap}px gap`)

    // Verify Prompts-only toggle in overflow menu (⋯) hides outputs and View reply restores them
    await page.locator('button[aria-label="Chat actions"]').click()
    await page.locator('[data-testid="toggle-prompts-only"]').click()
    await page.locator('[data-testid="prompts-only-bar"]').waitFor({ state: 'visible' })
    assert.equal(await page.locator('.msg-assistant').count(), 0, 'Prompts-only must hide assistant outputs')
    assert.equal(await page.locator('.activity-wrap').count(), 0, 'Prompts-only must hide activity groups')
    assert.equal(await page.locator('.msg-user').count(), 1, 'Prompts-only must keep user prompts')
    await page.locator('.msg-view-reply-btn').first().click()
    assert.equal(await page.locator('[data-testid="prompts-only-bar"]').count(), 0, 'View reply exits Prompts-only')
    assert.ok((await page.locator('.msg-assistant').count()) >= 2, 'Assistant outputs restored')

    // Verify Read image is visible inline even while Activity <details> is collapsed
    const activityDetails = page.locator('.activity-wrap details.activity-group').first()
    assert.equal(await activityDetails.getAttribute('open'), null, 'Activity details should stay collapsed')
    const activityGallery = page.locator('.activity-wrap [data-testid="image-gallery"]').first()
    assert.equal(await activityGallery.isVisible(), true, 'Read image gallery must be visible below collapsed Activity')
    assert.match(await activityGallery.locator('.img-gal-title').textContent(), /read-inspected\.png/)

    // Verify single-image gallery collapses & expands cleanly
    const singleGal = galleries.nth(2)
    assert.equal(await singleGal.locator('.img-gal-img').isVisible(), true)
    await singleGal.locator('.img-gal-toggle').click()
    assert.equal(await singleGal.locator('.img-gal-img').count(), 0, 'Image stage should collapse')
    assert.equal(await singleGal.locator('.img-gal-mini-thumb').isVisible(), true, 'Collapsed bar shows mini thumb')
    await singleGal.locator('.img-gal-toggle').click()
    assert.equal(await singleGal.locator('.img-gal-img').isVisible(), true, 'Image stage should expand again')

    // Verify 3-image carousel navigation (arrows + thumbnails) + grid compare toggle
    const carousel = galleries.nth(3)
    assert.match(await carousel.locator('.img-gal-counter').textContent(), /1 \/ 3/)
    await carousel.locator('.img-gal-next').click()
    assert.match(await carousel.locator('.img-gal-counter').textContent(), /2 \/ 3/)
    await carousel.locator('.img-gal-thumb').nth(2).click()
    assert.match(await carousel.locator('.img-gal-counter').textContent(), /3 \/ 3/)

    // Toggle to grid compare view and back to carousel
    await carousel.locator('button[aria-label="Switch to grid view"]').click()
    assert.equal(await carousel.locator('[data-testid="image-gallery-grid"] .img-gal-grid-cell').count(), 3)
    await carousel.locator('button[aria-label="Switch to carousel view"]').click()
    assert.equal(await carousel.locator('.img-gal-img').isVisible(), true)

    // Screenshot desktop view if SCREENSHOT_DIR is provided
    if (process.env.SCREENSHOT_DIR) {
      await carousel.scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'desktop-gallery.png') })
    }

    // Open fullscreen Lightbox from carousel at slide 3, navigate with keyboard ArrowLeft, then Escape
    await carousel.locator('button[aria-label="Open fullscreen"]').click()
    const lb = page.locator('.lb-backdrop')
    await lb.waitFor({ state: 'visible' })
    assert.match(await lb.locator('.lb-counter').textContent(), /3 \/ 3/)
    if (process.env.SCREENSHOT_DIR) {
      await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'desktop-lightbox.png') })
    }
    await page.keyboard.press('ArrowLeft')
    assert.match(await lb.locator('.lb-counter').textContent(), /2 \/ 3/)
    await page.keyboard.press('Escape')
    assert.equal(await lb.count(), 0, 'Escape must close Lightbox')

    // Verify mobile viewport (390x844): >=44px touch targets & no horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(150)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(overflow <= 2, `Expected no horizontal overflow on mobile, got ${overflow}px`)
    const fsBox = await carousel.locator('button[aria-label="Open fullscreen"]').boundingBox()
    assert.ok(fsBox && fsBox.width >= 44 && fsBox.height >= 44, 'Fullscreen button must meet 44x44 touch target')
    const navBox = await carousel.locator('.img-gal-next').boundingBox()
    assert.ok(navBox && navBox.width >= 44 && navBox.height >= 44, 'Carousel nav must meet 44x44 touch target')
    if (process.env.SCREENSHOT_DIR) {
      await carousel.scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'mobile-gallery.png') })
    }

    // Verify native-iOS connectivity bar on WiFi drop -> instant offline -> back online -> auto-dismiss
    const ctx = page.context()
    await ctx.setOffline(true)
    const connBar = page.locator('[data-testid="connection-bar"]')
    await connBar.waitFor({ state: 'visible', timeout: 2000 })
    assert.equal(await connBar.getAttribute('data-state'), 'offline')
    assert.match(await connBar.textContent(), /No internet connection/)
    if (process.env.SCREENSHOT_DIR) {
      await page.waitForTimeout(220)
      await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'mobile-offline-bar.png') })
    }
    await ctx.setOffline(false)
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="connection-bar"]')
      return !el || el.getAttribute('data-state') === 'recovered'
    }, { timeout: 3000 })
    await page.waitForFunction(() => !document.querySelector('[data-testid="connection-bar"]'), { timeout: 4000 })

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`)
  } finally {
    await browser?.close()
    await new Promise(resolve => instance.server.close(resolve))
    fs.rmSync(root, { recursive: true, force: true })
  }
})
