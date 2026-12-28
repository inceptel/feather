import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

const places = [['Wiki', 'wiki'], ['Jobs', 'scheduler'], ['Files', 'files']]
const link = (root, name) => root.getByRole('link', { name, exact: true })
const reload = page => page.reload({ waitUntil: 'domcontentloaded' })

for (const engine of ['webkit', 'chromium']) {
  test(engine + ' · Wiki, Jobs and Files each return directly to More on a phone, including after reload', async t => {
    const { page, open, button } = await setup(t, engine, false, 'block')
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
    await open('more')
    for (const [label, hash] of places) {
      await link(page, label).tap()
      const back = link(page, 'Back to More')
      await back.waitFor()
      assert.equal(new URL(page.url()).hash, '#' + hash)
      assert.equal(await page.locator('.topbar-title strong').innerText(), label)
      assert.equal(await button('Menu').count(), 0)
      const bounds = await back.boundingBox()
      assert.ok(bounds.width >= 44 && bounds.height >= 44 && bounds.x < 20)
      await reload(page)
      await back.tap()
      await link(page, 'Computer layout').waitFor()
      assert.equal(new URL(page.url()).hash, '#more')
      await reload(page)
      await page.locator('.phone .more').waitFor()
    }
  })

  test(engine + ' · a phone can leave the computer layout from the sidebar and keep its chat', async t => {
    const { page, open, a, touch } = await setup(t, engine, false, 'block')
    await open('more')
    await link(page, 'Computer layout').tap()
    await page.locator('.app-shell').waitFor()
    await reload(page)
    await touch('Menu')
    const drawer = page.locator('.sidebar.open')
    const phone = link(drawer, 'Phone layout')
    const bounds = await phone.boundingBox()
    assert.ok(bounds.height >= 44 && bounds.y < (await drawer.locator('.nav-menu').boundingBox()).y)
    await drawer.locator('.chat-row[href="#' + a.id + '"]').tap()
    await page.locator('.main-pane .composer-input:enabled').waitFor()
    await reload(page)
    await touch('Menu')
    await touch('Settings')
    await page.locator('.settings-dialog').waitFor()
    assert.equal(await link(page.locator('.settings-dialog'), 'Phone layout').count(), 0)
    await touch('Close settings')
    assert.equal(await phone.getAttribute('href'), '?layout=mobile#' + a.id)
    await phone.tap()
    await page.locator('.phone .composer-input:enabled').waitFor()
    await reload(page)
    await page.locator('.phone .composer-input:enabled').waitFor()
    assert.equal(new URL(page.url()).hash, '#' + a.id)
    await page.getByText('Please collect the notes.', { exact: true }).waitFor()
  })

  test(engine + ' · a computer keeps sidebar navigation and the phone link in Settings', async t => {
    const { page, base, button } = await setup(t, engine, true, 'block')
    await page.goto(base + '/?layout=desktop#wiki', { waitUntil: 'domcontentloaded' })
    for (const [name] of places) {
      await button(name).click()
      await page.locator('.topbar-title strong', { hasText: name }).waitFor()
      assert.equal(await link(page, 'Back to More').count(), 0)
      assert.equal(await link(page, 'Phone layout').count(), 0)
    }
    await button('Settings').click()
    await link(page.locator('.settings-dialog'), 'Phone layout').waitFor()
    await button('Close settings').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await reload(page)
    await button('Menu').click()
    await page.locator('.sidebar.open').waitFor()
    assert.equal(await link(page, 'Phone layout').count(), 0)
  })
}
