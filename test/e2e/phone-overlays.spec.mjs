import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { mockRecorder, setup } from './mobileFixture.mjs'
import { edges, shortScreen } from './shortScreen.mjs'

const short = [0, 817]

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
    for (const height of [817, 874]) {
      await page.setViewportSize({ width: 402, height })
      assert.equal((await edges(page, 'dialog.sheet'))[1], height)
      assert.equal(await sheet.evaluate(el => getComputedStyle(el, '::backdrop').height), height + 'px')
      assert.equal((await edges(page, '.sheet-inner'))[1], height)
    }
    await touch('Close menu')
    await sheet.waitFor({ state: 'detached' })
    await touch('Font')
    const input = page.getByLabel('Search fonts')
    await input.focus()
    await keyboard(page, 460, 12)
    assert.equal((await edges(page, 'dialog.sheet'))[1], 472)
    await input.blur()
    assert.equal((await edges(page, 'dialog.sheet'))[1], 874)
    await keyboard(page, 874, 0)
    assert.equal((await edges(page, 'dialog.sheet'))[1], 874)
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
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }))
    await open(a.id)
    await shortScreen(page)
    for (const height of [817, 874, 817]) {
      await page.setViewportSize({ width: 402, height })
      await page.evaluate(() => window.scrollTo(0, 57))
      assert.deepEqual(await edges(page, '#root'), [0, height])
      assert.equal((await edges(page, '.composer-row'))[1], height - 23)
    }
    const input = page.locator('.composer-input:enabled')
    await input.fill('one\ntwo\nthree')
    await touch('Expand editor')
    assert.deepEqual(await edges(page, '.composer-fullscreen'), short)
    await input.focus()
    await keyboard(page, 460, 12)
    assert.deepEqual(await edges(page, '.composer-fullscreen'), [12, 472])
    assert.deepEqual(await edges(page, '.composer-fullscreen .composer-row'), [84, 462])
    await keyboard(page, 817, 0)
    assert.deepEqual(await edges(page, '.composer-fullscreen'), short)
    await touch('Collapse editor')
    await page.locator('.md-table-expand').click()
    assert.deepEqual(await edges(page, '.md-table-modal'), short)
    await touch('Close expanded table')
    await touch('Open fullscreen')
    assert.deepEqual(await edges(page, '.lb-backdrop'), short)
    assert.equal((await edges(page, '.lb-topbar'))[0], 0)
    assert.equal((await edges(page, '.lb-thumbs'))[1], 817 - 12)
    await touch('Close image')
  })

  test(engine + ' · the composer buttons stay under the tap while the keyboard is open', async t => {
    const { page, open, a, button } = await setup(t, engine, false, 'block')
    await mockRecorder(page)
    const sent = []
    await page.route('**/api/sessions/*/send', route => {
      sent.push(route.request().postDataJSON().text)
      return route.fulfill({ json: { ok: true } })
    })
    await open(a.id)
    await shortScreen(page)
    const input = page.locator('.composer-input:enabled')
    const press = async name => {
      await input.focus()
      await keyboard(page, 400, 12)
      const control = button(name)
      await control.evaluate(el => {
        window.hit = false
        el.addEventListener('click', event => {
          const { top, bottom } = el.getBoundingClientRect()
          window.hit = document.documentElement.classList.contains('keyboard') &&
            top <= event.clientY && event.clientY <= bottom && bottom <= visualViewport.height + visualViewport.offsetTop
        }, { capture: true, once: true })
      })
      await control.tap()
      assert.equal(await page.evaluate(() => window.hit), true, name)
    }
    const draft = 'one\ntwo\nthree'
    await input.fill(draft)
    await press('Expand editor')
    await page.locator('.composer-fullscreen').waitFor()
    await press('Collapse editor')
    await page.locator('.composer-fullscreen').waitFor({ state: 'detached' })
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press('Attach files')])
    await chooser.setFiles([])
    await press('Send')
    await page.waitForFunction(() => document.querySelector('.composer-input').value === '')
    assert.deepEqual(sent, [draft])
    assert.equal(await input.evaluate(el => el === document.activeElement), false)
    assert.equal(await page.locator('html.keyboard').count(), 0)
    await press('Record voice memo')
    await button('Stop recording').waitFor()
  })

  test(engine + ' · a tap without a click releases on viewport growth or timeout', async t => {
    const { page, open, a } = await setup(t, engine, false, 'block')
    await open(a.id)
    const input = page.locator('.composer-input:enabled')
    const interrupt = async () => {
      await input.focus()
      await keyboard(page, 400, 12)
      const held = await input.evaluate(el => {
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        el.blur()
        return document.documentElement.classList.contains('keyboard')
      })
      assert.ok(held)
    }
    await interrupt()
    await keyboard(page, 410, 12)
    assert.equal(await page.locator('html.keyboard').count(), 0)
    await interrupt()
    await page.locator('html.keyboard').waitFor({ state: 'detached', timeout: 1500 })
  })

  test(engine + ' · the installed computer layout, drawer and dialogs stay inside the growing viewport', async t => {
    const { page, base, a, touch, button } = await setup(t, engine, false, 'block')
    await page.goto(base + '/?layout=desktop#' + a.id, { waitUntil: 'domcontentloaded' })
    await page.locator('.composer-input:enabled').waitFor()
    await shortScreen(page)
    for (const selector of ['#root', '.app-shell', '.main-pane']) assert.deepEqual(await edges(page, selector), short)
    assert.equal((await edges(page, '.composer'))[1], 817)
    const input = page.locator('.composer-input')
    await input.focus()
    await keyboard(page, 460, 12)
    assert.deepEqual(await edges(page, '#root'), [12, 472])
    assert.equal((await edges(page, '.composer'))[1], 472)
    await input.blur()
    assert.deepEqual(await edges(page, '#root'), short)
    await keyboard(page, 817, 0)
    const camera = await button('Screenshot bug report').boundingBox()
    assert.ok(camera.y >= 62 && camera.x >= 0 && camera.x + camera.width <= 402)
    await touch('Chat actions')
    assert.deepEqual(await edges(page, '.overflow-backdrop'), short)
    await touch('Rename chat')
    assert.deepEqual(await edges(page, '.modal-backdrop'), short)
    const [top, bottom] = await edges(page, '.modal-box')
    assert.ok(Math.abs(top + bottom - 817) <= 1)
    await touch('Cancel')
    await page.locator('.modal-backdrop').waitFor({ state: 'detached' })
    await touch('Menu')
    for (const height of [817, 874]) {
      await page.setViewportSize({ width: 402, height })
      for (const selector of ['#root', '.app-shell', '.main-pane', '.sidebar.open', '.sidebar-backdrop.open']) {
        assert.deepEqual(await edges(page, selector), [0, height])
      }
      assert.equal((await edges(page, '.composer'))[1], height)
      await edges(page, '.sidebar.open a[href^="?layout=mobile"]')
    }
    await touch('Settings')
    const [first, last] = await edges(page, '.settings-dialog')
    assert.ok(Math.abs(first + last - 874) <= 1)
    assert.equal(await page.locator('.settings-dialog').evaluate(el => getComputedStyle(el, '::backdrop').height), '874px')
    await touch('Close settings')
    // A genuinely smaller window must never put the controls below the visible screen.
    await page.setViewportSize({ width: 390, height: 700 })
    await page.waitForFunction(() => document.getElementById('root').clientHeight === 700)
    assert.deepEqual(await edges(page, '.sidebar.open'), [0, 700])
    assert.equal((await edges(page, '.composer'))[1], 700)
  })
}
