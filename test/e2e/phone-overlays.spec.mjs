import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'
import { edges, shortScreen } from './shortScreen.mjs'

const full = [0, 844]

async function keyboard(page, height, offsetTop) {
  await page.evaluate(([height, offsetTop]) => {
    Object.defineProperties(visualViewport, {
      height: { value: height, configurable: true },
      offsetTop: { value: offsetTop, configurable: true },
    })
    visualViewport.dispatchEvent(new Event('resize'))
  }, [height, offsetTop])
}

for (const engine of ['webkit', 'chromium']) {
  test(engine + ' · sheets fill the screen up to the keyboard and return to the bottom on blur', async t => {
    const { page, open, touch } = await setup(t, engine, false, 'block')
    await open('more')
    await shortScreen(page)
    await touch('Phone alerts')
    const sheet = page.locator('dialog.sheet')
    assert.equal((await edges(page, 'dialog.sheet'))[1], 844)
    assert.equal(await sheet.evaluate(el => getComputedStyle(el, '::backdrop').height), '844px')
    assert.equal((await edges(page, '.sheet-inner'))[1], 844)
    await touch('Close menu')
    await sheet.waitFor({ state: 'detached' })
    await touch('Font')
    const input = page.getByLabel('Search fonts')
    await input.focus()
    await keyboard(page, 460, 12)
    assert.equal((await edges(page, 'dialog.sheet'))[1], 472)
    await input.blur()
    assert.equal((await edges(page, 'dialog.sheet'))[1], 844)
    await keyboard(page, 787, 0)
    assert.equal((await edges(page, 'dialog.sheet'))[1], 844)
  })

  test(engine + ' · expanded composer, table and lightbox cover a phone with a short fixed viewport', async t => {
    const { page, root, open, touch, a } = await setup(t, engine, false, 'block')
    a.say('| Coast | Day |\n|---|---|\n| North | Monday |')
    const links = ['North', 'South'].map(name => {
      const file = path.join(root, name + '.svg')
      fs.writeFileSync(file, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle r="50"/></svg>')
      return '[' + name + '](' + file + ')'
    })
    a.say(links.join('\n'))
    await open(a.id)
    await shortScreen(page)
    const input = page.locator('.composer-input:enabled')
    await input.fill('one\ntwo\nthree')
    await touch('Expand editor')
    assert.deepEqual(await edges(page, '.composer-fullscreen'), full)
    await input.focus()
    await keyboard(page, 460, 12)
    assert.deepEqual(await edges(page, '.composer-fullscreen'), [12, 472])
    await keyboard(page, 787, 0)
    assert.deepEqual(await edges(page, '.composer-fullscreen'), full)
    await touch('Collapse editor')
    await page.locator('.md-table-expand').click()
    assert.deepEqual(await edges(page, '.md-table-modal'), full)
    await touch('Close expanded table')
    await touch('Open fullscreen')
    assert.deepEqual(await edges(page, '.lb-backdrop'), full)
    assert.equal((await edges(page, '.lb-topbar'))[0], 0)
    assert.equal((await edges(page, '.lb-thumbs'))[1], 844 - 12)
    await touch('Close image')
  })

  test(engine + ' · the installed computer layout, drawer and dialogs recover a missing status bar', async t => {
    const { page, base, a, touch, button } = await setup(t, engine, false, 'block')
    await page.goto(base + '/?layout=desktop#' + a.id, { waitUntil: 'domcontentloaded' })
    await page.locator('.composer-input:enabled').waitFor()
    await shortScreen(page, true)
    for (const selector of ['#root', '.app-shell', '.main-pane']) assert.deepEqual(await edges(page, selector), full)
    assert.equal((await edges(page, '.composer'))[1], 844)
    const input = page.locator('.composer-input')
    await input.focus()
    await keyboard(page, 460, 12)
    assert.deepEqual(await edges(page, '#root'), [12, 472])
    assert.equal((await edges(page, '.composer'))[1], 472)
    await input.blur()
    assert.deepEqual(await edges(page, '#root'), full)
    await keyboard(page, 787, 0)
    const camera = await button('Screenshot bug report').boundingBox()
    assert.ok(camera.y >= 59 && camera.x >= 0 && camera.x + camera.width <= 390)
    await touch('Chat actions')
    assert.deepEqual(await edges(page, '.overflow-backdrop'), full)
    await touch('Rename chat')
    assert.deepEqual(await edges(page, '.modal-backdrop'), full)
    const [top, bottom] = await edges(page, '.modal-box')
    assert.ok(Math.abs(top + bottom - 844) <= 1)
    await touch('Cancel')
    await page.locator('.modal-backdrop').waitFor({ state: 'detached' })
    await touch('Menu')
    for (const selector of ['.sidebar.open', '.sidebar-backdrop.open']) assert.deepEqual(await edges(page, selector), full)
    // The test runner can only aim a pointer inside the short viewport.
    await button('Settings').press('Enter')
    const [first, last] = await edges(page, '.settings-dialog')
    assert.ok(Math.abs(first + last - 844) <= 1)
    assert.equal(await page.locator('.settings-dialog').evaluate(el => getComputedStyle(el, '::backdrop').height), '844px')
    await touch('Close settings')
    // A genuinely smaller window must never put the controls below the visible screen.
    await page.setViewportSize({ width: 390, height: 700 })
    await page.waitForFunction(() => document.getElementById('root').clientHeight === 700)
    assert.deepEqual(await edges(page, '.sidebar.open'), [0, 700])
    assert.equal((await edges(page, '.composer'))[1], 700)
  })
}
