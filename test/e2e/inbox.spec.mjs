import test from 'node:test'
import assert from 'node:assert/strict'
import { setupInbox } from './mobileFixture.mjs'

const card = (id, kind, minutes, extra = {}) => ({
  id, kind, sessionId: null, archived: false, unread: false, updatedAt: Date.now() - minutes * 60_000,
  headline: 'Map ' + id, summary: 'Map notes', ...extra,
})

function seed(a) {
  // A saved Inbox can have both kinds for one chat, even though new turns
  // normally coalesce into one card. Surround the pair with already read cards.
  const link = { unread: true, sessionId: a.id, chatTitle: 'Story plan for autumn' }
  return [
    ...Array.from({ length: 28 }, (_, i) => card('question-' + i, 'needs_you', i + 1)),
    card('ask', 'needs_you', 15, { ...link, question: 'Map the whole return journey or only the trail through the park?' }),
    card('done', 'update', 52, link),
    ...Array.from({ length: 28 }, (_, i) => card('item-' + i, 'update', 38 + i)),
  ]
}

async function change(base, path, body) {
  const res = await fetch(base + '/api/inbox/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return res.json()
}

for (const engine of ['chromium', 'webkit']) {
  for (const desktop of [false, true]) {
    test(engine + ' · ' + (desktop ? 'desktop' : 'phone') + ' · opening from Chats, Inbox or a link applies the same rule', async t => {
      const { page, base, open, a } = await setupInbox(t, engine, desktop, seed)
      const badge = page.locator(desktop ? '.nav-count' : '.phone-dock .count')
      const list = page.locator('.mailbox-list')
      const search = page.getByRole('searchbox', { name: 'Search Inbox' })
      const ask = list.locator('[data-card-id="ask"]')
      const update = list.locator('[data-card-id="done"]')
      const clear = '/api/inbox/session/' + a.id + '/clear'
      async function check(visit) {
        const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith(clear)), visit()])
        assert.deepEqual((await response.json()).ids, ['done'])
        await page.locator('.composer-input:enabled').waitFor()
        await page.locator('.msg-assistant').first().waitFor()
        assert.equal(new URL(page.url()).hash, '#' + a.id)
        const { cards, unread } = await (await fetch(base + '/api/inbox?archived=1')).json()
        assert.equal(unread, 0)
        const question = cards.find(c => c.id === 'ask')
        assert.equal(question.archived, false)
        assert.equal(question.unread, false)
        assert.equal(cards.find(c => c.id === 'done').archived, true)
      }
      async function reset() {
        await change(base, 'bulk', { ids: ['ask', 'done'], patch: { archived: false, unread: true } })
        await open('inbox')
        await badge.filter({ hasText: /^2$/ }).waitFor()
        await update.waitFor()
        assert.equal(await list.locator('.age i').count(), 2)
      }

      await open(desktop ? 'inbox' : 'chats')
      const link = page.locator((desktop ? '.sidebar .chat-row' : '.library-rows .hit-row') + '[href="#' + a.id + '"]')
      await check(() => link.first().click())
      await reset()
      for (const row of [ask, update]) {
        await search.fill('Map')
        const selected = row.locator('.hit-row')
        await selected.evaluate(el => {
          el.scrollIntoView({ block: 'center' })
          // A mobile browser can scroll the row again before dispatching the tap.
          el.addEventListener('pointerdown', () => {
            window.inboxPosition = el.closest('.mailbox-list').scrollTop
          }, { once: true })
        })
        await check(() => desktop ? selected.click() : selected.tap())
        const before = await page.evaluate(() => window.inboxPosition)
        assert.ok(before > 300)
        if (!desktop && row === ask) await page.getByRole('button', { name:'Inbox', exact:true }).tap()
        else await page.goBack()
        await ask.waitFor()
        await badge.waitFor({ state: 'detached' })
        await update.waitFor({ state: 'detached' })
        assert.equal(await search.inputValue(), 'Map')
        assert.equal(await list.locator('.age i').count(), 0)
        const after = await list.evaluate(el => el.scrollTop)
        assert.ok(Math.abs(after - before) <= 1, 'Expected scroll ' + before + ', got ' + after)
        await reset()
      }
      await check(() => open(a.id))
    })
  }

  test(engine + ' · swipe, cancel, Snooze, standalone detail and Archive all with Undo', async t => {
    const { page, base, button } = await setupInbox(t, engine, false, () => [
      card('first','update',2,{unread:true}),
      card('question','needs_you',5,{unread:true,question:'Which map?',rawText:'**See the map**'}),
      card('last','update',7),
      card('later','update',8,{snoozedUntil:Date.now()+3600_000}),
    ])
    await page.goto(base + '/inbox', { waitUntil: 'domcontentloaded' })
    const row = id => page.locator('[data-card-id="' + id + '"]')
    const hit = id => row(id).locator('.hit-row')
    const dots = page.locator('.mailbox-list .age i')
    const badge = page.locator('.phone-dock .count')
    const tab = name => page.getByRole('tab', {name,exact:true})
    const swipe = (id, x, cancel = false) => hit(id).evaluate((el, [dx, cancel]) => {
      function dispatch(type, clientX) {
        const event = new Event(type, { bubbles: true })
        Object.assign(event, { touches: [{clientX,clientY:120}] })
        el.dispatchEvent(event)
      }
      dispatch('touchstart', 160)
      dispatch('touchmove', 160 + dx)
      dispatch(cancel ? 'touchcancel' : 'touchend', 160 + dx)
    }, [x, cancel])
    await hit('first').waitFor()
    assert.equal(await badge.innerText(), '2')
    assert.deepEqual(await page.getByTestId('inbox-card').evaluateAll(rows => rows.map(el => el.dataset.cardId)), ['question','first','last'])
    await hit('question').tap()
    await row('question').locator('.markdown strong').getByText('See the map').waitFor()
    await badge.filter({hasText:/^1$/}).waitFor()
    await hit('question').tap()
    assert.equal(await hit('question').getAttribute('aria-expanded'), 'false')
    await page.getByRole('searchbox').fill('first')
    assert.equal(await button('Archive all updates').count(),0)
    await button('Clear search').tap()
    await swipe('first', 104, true)
    assert.equal(await button('Undo').count(), 0)
    await swipe('first', -90)
    await page.getByRole('dialog',{ name: 'Snooze until' }).getByText('In four hours').tap()
    await hit('first').waitFor({state:'detached'})
    await badge.waitFor({state:'detached'})
    await tab('Snoozed').tap()
    await hit('later').waitFor()
    await hit('first').waitFor()
    await button('Undo').tap()
    await hit('first').waitFor({state:'detached'})
    await tab('Inbox').tap()
    await hit('first').waitFor()
    await swipe('first', 90)
    await hit('first').waitFor({state:'detached'})
    await button('Undo').tap()
    await hit('first').waitFor()
    await button('Archive all updates').tap()
    await hit('last').waitFor({state:'detached'})
    assert.equal(await page.getByTestId('inbox-card').count(),1)
    assert.ok(await hit('question').isVisible())
    await button('Undo').tap()
    await hit('last').waitFor()
    await hit('first').waitFor()
    assert.equal(await dots.count(),1)
    assert.equal(await badge.innerText(),'1')
    await hit('question').focus()
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Snooze')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Archive')
    await page.keyboard.press('Enter')
    await hit('question').waitFor({ state:'detached' })
    await tab('Archive').tap()
    await hit('question').waitFor()
    await swipe('question',90)
    await hit('question').waitFor({state:'detached'})
    await tab('Inbox').tap()
    await hit('question').waitFor()
  })
}
