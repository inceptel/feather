import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { buildBugPrompt } from '../../server/core/bugs.js'
import { failingServer, startError } from '../failed-launch.js'

const playwright = createRequire(import.meta.url)('playwright')

for (const engine of ['chromium', 'webkit']) {
  test(engine + ' · a failed launch stays private in the chat, console and screenshot report', async t => {
    const browser = await playwright[engine].launch()
    t.after(() => browser.close())
    const { base, id, check } = await failingServer(t)
    const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(10000)
    const messages = []
    page.on('console', message => messages.push(message.text()))
    page.on('pageerror', error => messages.push(error.stack))
    const button = name => page.getByRole('button', { name, exact: true })
    const alert = page.getByRole('alert').filter({ hasText: startError })
    await page.goto(base + '/?layout=desktop#' + id + '/terminal')
    await button('Resume session').tap()
    await alert.waitFor()
    check(await page.locator('body').innerText(), ...messages)
    await page.goto(base + '/')
    await button('New chat').tap()
    await page.locator('.ai-row').filter({ hasText: 'Codex' }).tap()
    await alert.waitFor()
    check(await page.locator('body').innerText(), ...messages)
    await button('Close menu').tap()
    await page.locator('.hit-row[href="#' + id + '"]').tap()
    await page.locator('.composer-input').fill('Continue')
    const [send] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/send')),
      button('Send').tap(),
    ])
    const reply = await send.json()
    check(JSON.stringify(reply))
    assert.ok(reply.error === startError)
    await page.locator('.composer-status-bar').getByText(startError, { exact: true }).waitFor()
    check(await page.locator('body').innerText())

    // Even if a caller reports this error to the console, the captured context is safe.
    await page.evaluate(message => console.error(message), reply.error)
    await button('Chat actions').tap()
    await button('Report a bug').tap()
    await page.locator('.bug-shot-img').waitFor()
    await page.locator('.bug-note').fill('Could not send')
    const [bug] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/bugs')),
      button('File Bug').tap(),
    ])
    const report = bug.request().postDataJSON()
    const prompt = buildBugPrompt(report)
    check(JSON.stringify(report), prompt, await bug.text(), ...messages)
    assert.ok(report.screenshotPath && prompt.includes(startError))
    await alert.waitFor()
    check(await page.locator('body').innerText(), ...messages)
  })
}
