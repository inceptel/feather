import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createFeatherServer } from '../../server/index.js'

const require = createRequire(import.meta.url)
function playwright() {
  try { return require('playwright') }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return require(process.env.FEATHER_PLAYWRIGHT || 'playwright')
  }
}

async function fixture(t, name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-recover-'))
  const dir = path.join(root, '.codex', 'sessions')
  fs.mkdirSync(dir, { recursive: true })
  function chat(title) {
    const id = randomUUID()
    const file = path.join(dir, 'rollout-demo-' + id + '.jsonl')
    const push = payload => fs.appendFileSync(file, JSON.stringify({
      type: 'response_item', timestamp: new Date().toISOString(), payload,
    }) + '\n')
    const reply = text => push({ type: 'message', id: randomUUID(), role: 'assistant', content: [{ type: 'output_text', text }] })
    push({ type: 'message', id: randomUUID(), role: 'user', content: [{ type: 'input_text', text: title }] })
    return { id, file, push, reply }
  }

  const a = chat('First request')
  const b = chat('Second request')
  b.reply('Second history')
  const app = createFeatherServer({ HOME: root, FEATHER_READ_ONLY: '1', FEATHER_LLM_GATEWAYS: '[]' })
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + app.server.address().port
  const browser = await playwright()[name].launch()
  const errors = [], writes = []
  t.after(async () => {
    await browser.close()
    app.close()
    fs.rmSync(root, { force: true, recursive: true })
    assert.deepEqual(errors, [])
    assert.deepEqual(writes, [])
  })
  // Inject faults at page.route. WebKit sends requests from a controlled
  // document outside that interception point. Worker coverage is in mobile.spec.
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })
  page.setDefaultTimeout(7500)
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', r => { if (r.method() !== 'GET' && !/^\/api\/inbox\/session\/[a-f0-9-]{36}\/clear$/.test(new URL(r.url()).pathname)) writes.push(r.method()) })
  await page.route(/\/api\/sessions\?/, async route => {
    const response = await route.fetch()
    const json = await response.json()
    for (const session of json.sessions) session.hasTmux = true
    await route.fulfill({ response, json })
  })
  await page.routeWebSocket(/\/api\/terminal\?/, ws => {
    ws.onMessage(data => { if (!String(data).startsWith('{"type":"resize"')) writes.push('terminal input') })
  })
  const open = async () => {
    const ready = page.waitForResponse(r => r.url().includes('/' + a.id + '/stream'))
    await page.goto(base + '/#' + a.id, { waitUntil: 'domcontentloaded' })
    await ready
  }
  const button = name => page.locator('main').getByRole('button', { name, exact: true })
  return { page, open, a, b, button, base }
}

for (const name of ['chromium', 'webkit']) {
  test(name + ': live replies survive missing history and older page failures, with output fetched on demand', async t => {
    const { page, a, button, open } = await fixture(t, name)
    for (let i = 0; i < 61; i++) {
      a.push({ type: 'function_call', call_id: 'pair' + i, name: 'exec', arguments: JSON.stringify({ cmd: 'step ' + i }) })
      a.push({ type: 'function_call_output', call_id: 'pair' + i, output: i === 60 ? 'Large result marker ' + 'x'.repeat(2 ** 20) : 'ok' })
    }
    a.reply('Latest saved message')
    // Test the manual retry independently of the automatic retry in the next test.
    const now = new Date()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(new Date(now.getTime() + 60_000))
    let blockRecent = true, blockOlder = true, outputLoads = 0
    await page.route(/\/messages\?/, route => {
      const q = new URL(route.request().url()).searchParams
      if (q.get('view') !== 'chat') {
        if (++outputLoads === 1) return route.fulfill({ status: 503, json: {} })
      } else if (q.has('end') ? blockOlder : blockRecent) {
        return route.fulfill({ status: 503, json: {} })
      }
      return route.continue()
    })
    await open()
    await button('Retry now').waitFor()
    assert.equal(await page.getByText('Send a message to start the conversation.').count(), 0)
    a.reply('During outage')
    await page.getByText('During outage').waitFor()
    blockRecent = false
    await button('Retry now').tap()
    await page.getByText('Latest saved message').waitFor()
    await button('Retry earlier messages').waitFor()
    a.reply('After outage')
    await page.getByText('After outage').waitFor()
    blockOlder = false
    await button('Retry earlier messages').tap()
    await page.locator('.chat-column .msg-user').getByText('First request').waitFor()
    assert.equal(await page.locator('.chat-column .msg-user').count(), 1)
    assert.deepEqual(await page.locator('.msg-assistant .markdown').allTextContents(),
      ['Latest saved message', 'During outage', 'After outage'].map(s => s + '\n'))
    assert.equal(outputLoads, 0)
    await page.locator('.activity-summary').first().tap()
    await page.locator('.tool-card > summary').last().tap()
    await button('Retry loading output').tap()
    await page.locator('.tool-pre').filter({ hasText: 'Large result marker' }).waitFor()
    assert.equal(outputLoads, 2)
  })

  test(name + ': background return, Terminal, reload and rapid navigation recover without leaking rows or drafts', async t => {
    const { page, a, b, button, open } = await fixture(t, name)
    a.reply('First history')
    let deny = true, stalled, loads = 0
    await page.route(/\/messages\?/, route => {
      loads++
      if (route.request().url().includes(b.id) && !stalled) {
        stalled = route
        return
      }
      if (deny) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"messages":[' })
      return route.continue()
    })
    await open()
    await button('Retry now').waitFor()
    deny = false
    // First repair happens with no input at all.
    await page.locator('.msg-assistant').getByText('First history').waitFor()
    assert.ok(loads >= 2)
    const draft = page.locator('textarea').last()
    await draft.fill('Unsent first draft')
    deny = true
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await button('Retry now').waitFor()
    assert.equal(await page.locator('.msg-assistant').count(), 1)
    await button('Chat actions').tap()
    await button('Terminal').tap()
    await page.locator('.term-key').first().waitFor()
    deny = false
    const refresh = page.waitForResponse(r => r.url().includes('/messages?'))
    await button('Chat').tap()
    await refresh
    await button('Retry now').waitFor({ state: 'detached' })
    assert.equal(await draft.inputValue(), 'Unsent first draft')
    const switched = page.waitForRequest(r => r.url().includes('/' + b.id + '/messages'))
    await page.evaluate(id => { location.hash = id }, b.id)
    await switched
    await page.getByText('Loading messages…').waitFor()
    assert.equal(await page.locator('.msg-assistant').count(), 0)
    assert.equal(await draft.inputValue(), '')
    await page.evaluate(id => { location.hash = id }, a.id)
    await page.locator('.msg-assistant').getByText('First history').waitFor()
    await stalled.continue()
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.msg-assistant').getByText('Second history').count(), 0)
    assert.equal(await draft.inputValue(), 'Unsent first draft')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('.msg-assistant').getByText('First history').waitFor()
    assert.equal(await page.locator('.msg-assistant').count(), 1)
    assert.equal(await draft.inputValue(), 'Unsent first draft')
  })
}

test('a late first stream catches up, and a suspended request times out without losing history', async t => {
  const { page, a, button, base } = await fixture(t, 'chromium')
  let pendingStream, stalled, loads = 0
  await page.route(/\/stream\?/, route => {
    if (!pendingStream) { pendingStream = route; return }
    return route.continue()
  })
  await page.route(/\/messages\?/, route => {
    loads++
    if (loads === 3) { stalled = route; return }
    return route.continue()
  })
  await page.clock.install()
  const opened = page.waitForRequest(r => r.url().includes('/stream?'))
  const start = page.goto(base + '/#' + a.id, { waitUntil: 'domcontentloaded' })
  await Promise.all([start, opened])
  await page.locator('.chat-column .msg-user').waitFor()
  a.reply('Between history and subscription')
  await pendingStream.continue()
  await page.getByText('Between history and subscription').waitFor()
  assert.equal(loads, 2)
  await button('Chat actions').tap()
  await button('Files').tap()
  const delayed = page.waitForRequest(r => r.url().includes('/messages?'))
  await button('Chat').tap()
  await delayed
  await page.clock.fastForward(16_000)
  await button('Retry now').waitFor()
  assert.equal(await page.locator('.msg-assistant').count(), 1)
  // The retry banner disappears as the request starts. The Playwright
  // route callback can run later, especially under load.
  const retry = page.waitForResponse(r => r.url().includes('/messages?') && loads === 4)
  await page.clock.fastForward(1500)
  await button('Retry now').waitFor({ state: 'detached' })
  await retry
  assert.equal(loads, 4)
  await stalled.continue()
  assert.equal(await page.locator('.msg-assistant').count(), 1)
})
