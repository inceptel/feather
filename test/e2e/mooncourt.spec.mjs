import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './chatFixture.mjs'

for (const [engine, desktop] of [['webkit', false], ['chromium', true]]) {
  test(engine + ' · a missed serve moves History and a new file renames the same court', async t => {
    const { page, a, root, open, button } = await setup(t, engine, desktop)
    const examples = path.join(root, 'docs', 'examples')
    fs.mkdirSync(examples, { recursive: true })
    for (const name of ['mooncourt.html', 'mooncourt.live.json']) {
      fs.copyFileSync(new URL('../../docs/examples/' + name, import.meta.url), path.join(examples, name))
    }
    a.say('[Mooncourt](./docs/examples/mooncourt.html#live)')
    await open(a.id)
    await button('Open here · Mooncourt').waitFor()
    assert.equal(await page.locator('.live-card iframe').count(),0)
    await button('Open here · Mooncourt').click()
    const game = page.frameLocator('.live-card iframe')
    const title = game.locator('h1')
    const history = button('Sent message history')
    await game.getByText('Mooncourt', { exact: true }).waitFor()
    const heading = await title.elementHandle(), original = await history.elementHandle()
    await button('Chat effects').click()
    const first = await history.boundingBox()
    await game.locator('#serve').click()
    await button('Undo').waitFor()
    await page.waitForFunction(() => document.querySelector('.composer .in-flight')?.getBoundingClientRect().width <= 44.1)
    const moved = await history.boundingBox()
    assert.ok(Math.hypot(first.x - moved.x, first.y - moved.y) > 175)
    assert.ok(await history.evaluate((el, node) => el === node, original))
    await button('Undo').click()
    await button('Share new files').click()
    await page.locator('.composer input[type=file]').setInputFiles({
      name: 'title.txt', mimeType: 'text/plain', buffer: Buffer.from('Evening match\nSecond line'),
    })
    await game.getByText('Evening match', { exact: true }).waitFor()
    a.say('Is the next serve ready?')
    await page.getByText('Is the next serve ready?').waitFor()
    assert.ok(await title.evaluate((el, node) => el === node, heading))
    assert.equal(await game.locator('#cpu').innerText(), '1')
    assert.equal(await page.locator('.attach-chip').count(), 1)
  })
}
