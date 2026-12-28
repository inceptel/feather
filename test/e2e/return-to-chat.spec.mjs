import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setup, setupInbox } from './mobileFixture.mjs'
import { createBridgeTokenStore } from '../../server/core/bridge-tokens.js'
import { pushPayload } from '../../server/core/phone-alert-rules.js'

function history(chat) {
  for (let i = 0; i < 36; i++) chat.say('Trail note ' + i + '. Directions and walking time for this stretch.')
}

async function settled(pane) {
  return pane.evaluate(async el => {
    await document.fonts.ready
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    return el.scrollHeight - el.clientHeight - el.scrollTop
  })
}

async function atBottom(pane, label) {
  const gap = await settled(pane)
  assert.ok(Math.abs(gap) <= 2, label + ' left ' + gap + ' px below the pane')
}

function visibility(page, hidden) {
  return page.evaluate(hidden => {
    if (hidden) Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    else delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
    if (hidden) window.chat.close()
  }, hidden)
}

// Keep the app's actual stream and dispatch a batch in the same frame as the
// resize. Waiting for network traffic here would let ResizeObserver run first.
async function stream(page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(url, options) {
        super(url, options)
        if (this.url.includes('/stream?view=chat')) window.chat = this
      }
    }
    let cursor = 1_000_000
    window.deliver = count => {
      for (let i = 0; i < count; i++) {
        const text = 'New reply ' + ++cursor + '. More details from the trail. '.repeat(16)
        const data = JSON.stringify({ uuid: crypto.randomUUID(), role: 'assistant', content: [{ type: 'text', text }] })
        window.chat.dispatchEvent(new MessageEvent('message', { data, lastEventId: String(cursor) }))
      }
    }
  })
}

for (const engine of ['webkit', 'chromium']) {
  test(engine + ' · keep following across growth and incoming replies in the same frame', async t => {
    const { page, open, a } = await setup(t, engine, false, 'block')
    history(a)
    await stream(page)
    await page.setViewportSize({ width: 402, height: 874 })
    await open(a.id)
    const pane = page.locator('.msg-wrap > .scroll-body')
    await pane.getByText('Trail note 35.').waitFor()
    await atBottom(pane, 'opened')
    for (const [kind, count] of [['app', 1], ['app', 3], ['keyboard', 1], ['keyboard', 4], ['banner', 2]]) {
      const label = kind + ' with ' + count
      await page.evaluate(kind => {
        if (kind === 'app') document.getElementById('root').style.bottom = '57px'
        if (kind === 'banner') dispatchEvent(new Event('offline'))
        if (kind === 'keyboard') {
          document.querySelector('.composer-input').focus()
          Object.defineProperty(visualViewport, 'height', { value: 460, configurable: true })
          visualViewport.dispatchEvent(new Event('resize'))
        }
      }, kind)
      await atBottom(pane, 'shrink before ' + label)
      const result = await pane.evaluate((el, [kind, count]) => {
        const height = el.clientHeight, top = el.scrollTop, before = el.scrollHeight
        if (kind === 'app') document.getElementById('root').style.bottom = ''
        if (kind === 'banner') dispatchEvent(new Event('online'))
        if (kind === 'keyboard') {
          delete visualViewport.height
          visualViewport.dispatchEvent(new Event('resize'))
        }
        // Force layout so the browser clamps the old scrollTop before delivery.
        const growth = el.clientHeight - height
        const clamp = top - el.scrollTop
        window.deliver(count)
        return { growth, clamp, added: el.scrollHeight - before }
      }, [kind, count])
      assert.equal(result.clamp, result.growth, label)
      assert.ok(result.growth > 0 && result.added > 100 * count, label)
      if (kind === 'app') assert.equal(result.growth, 57)
      if (kind === 'keyboard') assert.ok(result.growth > 350)
      await atBottom(pane, label)
    }

    const line = pane.getByText('Trail note 12.')
    await line.evaluate(el => el.scrollIntoView({ block: 'start' }))
    await settled(pane)
    const y = () => line.evaluate(el => el.getBoundingClientRect().top)
    const before = await y()
    await page.setViewportSize({ width: 402, height: 480 })
    await settled(pane)
    await page.setViewportSize({ width: 402, height: 874 })
    await page.evaluate(() => window.deliver(3))
    await settled(pane)
    assert.ok(Math.abs(await y() - before) <= 1, 'keep the same line while reading')
  })

  test(engine + ' · a small scroll above the newly clamped bottom still pauses following', async t => {
    // Playwright supports native wheel input on WebKit outside mobile emulation.
    const { page, base, a, button } = await setup(t, engine, true, 'block')
    history(a)
    await stream(page)
    await page.setViewportSize({ width: 402, height: 874 })
    await page.goto(base + '/?layout=mobile#' + a.id, { waitUntil: 'domcontentloaded' })
    const pane = page.locator('.msg-wrap > .scroll-body')
    await pane.getByText('Trail note 35.').waitFor()
    await page.evaluate(() => { document.getElementById('root').style.bottom = '57px' })
    await atBottom(pane, 'short pane')
    await pane.evaluate(el => {
      // WebKit can split a wheel gesture across frames. Grow the pane by
      // all but six pixels of the movement before the app sees the scroll.
      el.addEventListener('scroll', function move() {
        const distance = el.scrollHeight - el.clientHeight - el.scrollTop
        if (distance <= 6) return
        el.removeEventListener('scroll', move, true)
        document.getElementById('root').style.bottom = (57 - distance + 6) + 'px'
        window.gap = el.scrollHeight - el.clientHeight - el.scrollTop
        window.deliver(1)
      }, true)
    })
    await page.mouse.move(205, 400)
    await page.mouse.wheel(0, -63)
    await pane.getByText('New reply 1000001.').waitFor()
    assert.equal(await page.evaluate(() => window.gap), 6)
    assert.ok(await settled(pane) > 100)
    await button('Jump to bottom').waitFor()
  })

  test(engine + ' · Chats, Inbox, a waking backlog and an alert link with late formatting open at the end', async t => {
    const { page, base, open, a, b, touch } = await setupInbox(t, engine, false, a => [{
      id: 'walk', sessionId: a.id, kind: 'needs_you', headline: 'Which trail?', unread: true, updatedAt: Date.now(),
    }])
    history(a)
    history(b)
    await stream(page)
    await open('chats')
    const pane = page.locator('.msg-wrap > .scroll-body')
    await page.locator('.library-rows .hit-row[href="#' + a.id + '"]').tap()
    await pane.getByText('Trail note 35.').waitFor()
    await atBottom(pane, 'Chats')
    await touch('Chats')
    await touch('Inbox')
    await page.locator('[data-card-id="walk"] .hit-row').tap()
    await pane.getByText('Trail note 35.').waitFor()
    await atBottom(pane, 'Inbox')
    await visibility(page, true)
    for (let i = 0; i < 12; i++) a.say('While away ' + i + '. A new stretch of trail.')
    await visibility(page, false)
    await pane.getByText('While away 11.').waitFor()
    await atBottom(pane, 'wake with a backlog')

    b.say('```js\n' + 'const distance = 42\n'.repeat(44) + '```\n\nLast note after code.')
    let release
    const gate = new Promise(resolve => { release = resolve })
    t.after(release)
    await page.route(/\/syntax-[\w-]+\.js$/, async route => { await gate; await route.continue() })
    const url = pushPayload(base, { sessionId: b.id }).notification.navigate
    await Promise.all([page.waitForRequest(/\/syntax-[\w-]+\.js$/), page.goto(url, { waitUntil: 'domcontentloaded' })])
    assert.equal(await pane.getByText('Last note after code.').count(), 0)
    await page.setViewportSize({ width: 368, height: 857 })
    release()
    await pane.locator('code.hljs .hljs-keyword').first().waitFor()
    await pane.getByText('Last note after code.').waitFor()
    await atBottom(pane, 'alert link with late code')
  })

  test(engine + ' · finished history arriving before replay replaces a streaming draft on wake', async t => {
    const { root, page, base, open } = await setupInbox(t, engine, false, () => [])
    const id = randomUUID()
    const folder = path.join(root, '.feather', 'omp-sessions', id)
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, 'walk.jsonl')
    fs.writeFileSync(file, JSON.stringify({ type: 'session', id, title: 'Walking route', cwd: root }) + '\n')
    const append = (...messages) => fs.appendFileSync(file, messages.map(message =>
      JSON.stringify({ type: 'message', id: randomUUID(), timestamp: new Date().toISOString(), message }) + '\n'
    ).join(''))
    const step = key => [
      { role: 'assistant', content: [{ type: 'toolCall', id: key, name: 'read', arguments: { path: 'route.md' } }] },
      { role: 'toolResult', toolCallId: key, toolName: 'read', content: 'Map notes' },
    ]
    append({ role: 'assistant', content: 'Previous stops on the trail. '.repeat(60) },
      { role: 'user', content: 'Plan another walk.' }, ...step('map'))
    const tokensDir = path.join(root, 'state', 'tokens')
    createBridgeTokenStore({ tokensDir, port: new URL(base).port }).issueEnv(id)
    const token = fs.readFileSync(path.join(tokensDir, fs.readdirSync(tokensDir)[0]), 'utf8')
    async function event(body) {
      const res = await fetch(base + '/api/internal/sessions/' + id + '/events', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Feather-Bridge-Token': token },
        body: JSON.stringify(body),
      })
      assert.equal(res.status, 200)
    }

    await stream(page)
    await open(id)
    const pane = page.locator('.msg-wrap > .scroll-body')
    await pane.getByText('Plan another walk.').waitFor()
    await page.waitForFunction(() => window.chat?.readyState === EventSource.OPEN)
    await event({ type: 'assistant_snapshot', text: 'Partial draft. ' + 'Unfinished route with several stops. '.repeat(24) })
    await pane.getByText('Partial draft.').waitFor()
    await atBottom(pane, 'streaming')
    await visibility(page, true)
    await event({ type: 'assistant_end' })
    append(...step('lake'), ...step('park'), {
      role: 'assistant', content: 'Follow the path along the lake. '.repeat(60) + 'End of walk.', stopReason: 'stop',
    })
    await event({ type: 'agent_end' })

    // Let history advance the cursor before the event stream reconnects.
    let release
    const gate = new Promise(resolve => { release = resolve })
    t.after(release)
    await page.route('**/stream?*lastEventId=*', async route => { await gate; await route.continue() })
    await visibility(page, false)
    await pane.getByText('End of walk.').waitFor()
    release()
    await page.waitForFunction(() => window.chat?.readyState === EventSource.OPEN)
    await pane.locator('.activity-count').filter({ hasText: /3\s*steps/ }).waitFor()
    await atBottom(pane, 'finished while away')
    assert.equal(await pane.getByText('Partial draft.').count(), 0)
    assert.equal(await pane.locator('.working-pill').count(), 0)
  })
}
