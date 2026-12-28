import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createFeatherServer } from '../../server/index.js'

const require = createRequire(import.meta.url)
function playwright() {
  try { return require('playwright') }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return require(process.env.FEATHER_PLAYWRIGHT || 'playwright')
  }
}

test('Codex on compact desktop shows live questions and keeps terminal keyboard shortcuts separate', async () => {
  const { chromium } = playwright()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-codex-'))
  const sid = randomUUID()
  const file = path.join(root, '.codex', 'sessions', `rollout-demo-${sid}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const push = payload => fs.appendFileSync(file, JSON.stringify({
    type: 'response_item', timestamp: new Date().toISOString(), payload,
  }) + '\n')
  const call = (call_id, name, input) => {
    push({ type: 'function_call', call_id, name, arguments: JSON.stringify(input) })
    push({ type: 'function_call_output', call_id, output: '{"accepted":true}' })
  }
  push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Prepare a draft' }] })
  call('work', 'exec', { code: 'checkDraft()' })
  call('update', 'send_message_to_user_async', { message: '[Read draft](https://example.org/draft)' })
  const instance = createFeatherServer({ HOME: root, FEATHER_LLM_GATEWAYS: '[]', FEATHER_REAP_OWNED_ONLY: '1' })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 368, height: 800 }, isMobile: true, hasTouch: true })
    page.setDefaultTimeout(7500)
    const keys = [], writes = [], errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', r => { if (r.method() === 'POST' && !/^\/api\/inbox\/session\/[a-f0-9-]{36}\/clear$/.test(new URL(r.url()).pathname)) writes.push(r.url()) })
    await page.route(/\/api\/sessions\?/, async route => {
      const response = await route.fetch()
      const json = await response.json()
      const session = json.sessions.find(s => s.id === sid)
      session.hasTmux = true
      await route.fulfill({ response, json })
    })
    await page.routeWebSocket(/\/api\/terminal\?/, socket => {
      socket.onMessage(data => {
        if (!String(data).startsWith('{"type":"resize"')) keys.push(data)
      })
    })
    await page.goto(`http://127.0.0.1:${instance.server.address().port}/?layout=desktop#${sid}`, { waitUntil: 'domcontentloaded' })
    const link = page.getByRole('link', { name: 'Read draft' })
    await link.waitFor()
    assert.equal(await link.getAttribute('href'), 'https://example.org/draft')
    const question = { title: 'Choose between $30 and $40.', options: ['First', 'Second', 'Neither'] }
    call('question', 'request_user_input_async', { questions: [question, { title: 'Any details?' }] })
    call('later', 'exec', { code: 'nextTask()' })
    const card = page.locator('.codex-questions')
    await card.waitFor()
    await page.locator('.activity-group').nth(1).waitFor()
    assert.deepEqual(await card.locator('.question-choice').allTextContents(), question.options)
    assert.ok((await card.innerText()).includes(question.title))
    assert.ok((await card.innerText()).includes('Any details?'))
    assert.equal(await page.locator('.activity-group[open]').count(), 0)
    assert.equal(await page.locator('.tool-card').count(), 0)
    for (const summary of await page.locator('.activity-summary').all()) await summary.tap()
    await page.locator('.tool-card').nth(1).waitFor()
    assert.equal(await page.locator('.tool-card').count(), 2)
    assert.equal(await page.locator('.working-pill').count(), 1)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await card.waitFor()
    assert.equal(await card.count(), 1)
    assert.equal(await link.count(), 1)
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await card.getByRole('button', { name: 'Send answers' }).isDisabled())
    assert.equal(await card.getByText('Open Terminal').count(), 0)
    await page.getByRole('main').getByRole('button', { name: 'Terminal', exact:true }).tap()
    const key = page.getByRole('button', { name: 'Shift+Left' })
    await page.locator('button[aria-label="Shift+Left"]:enabled').waitFor()
    assert.deepEqual(keys, [])
    assert.ok(await page.locator('.term-key').evaluateAll(nodes => nodes.every(n => n.offsetWidth >= 44 && n.offsetHeight >= 44)))
    await key.tap()
    await page.getByRole('main').getByRole('button', { name: 'Chat', exact: true }).tap()
    await card.waitFor()
    assert.deepEqual(keys, ['\x1b[1;2D'])
    assert.deepEqual(writes, [])
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    await instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
