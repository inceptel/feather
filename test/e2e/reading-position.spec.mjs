import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'

const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="teal"/></svg>'
const settled = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))))
const y = line => line.evaluate(el => el.getBoundingClientRect().top)
const top = pane => pane.evaluate(el => el.scrollTop)
const bottom = pane => pane.evaluate(el => Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 2)

async function closeTo(actual, expected) {
  const measured = await actual
  assert.ok(Math.abs(measured - expected) <= 1, 'Expected ' + expected + ' px, saw ' + measured + ' px')
}

for (const [engine, desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  const device = engine + (desktop ? ' desktop' : ' phone')
  test(device + ' · let me read even just above the latest reply, and follow again when I return', async t => {
    const {page, open, b, button} = await setup(t, engine, desktop, 'block')
    for (let i=0; i<30; i++) b.say('Earlier note ' + i + '. This reply stretches across several lines on a phone.')
    await open(b.id)
    const pane = page.locator('.msg-wrap > .scroll-body')
    await pane.getByText('Earlier note 29.').waitFor()
    await settled(page)
    assert.ok(await bottom(pane))
    await pane.evaluate(el => el.scrollTop -= 78)
    await settled(page)
    const start = await top(pane)
    for (let i=0; i<4; i++) {
      b.say('Incoming reply ' + i + '. More details are arriving as the previous answer is being read.')
      await pane.getByText('Incoming reply ' + i + '.').waitFor()
      await settled(page)
      await closeTo(top(pane), start)
    }
    const jump = button('Jump to bottom')
    assert.match(await jump.innerText(), /4 new/)
    await jump.click()
    await page.waitForFunction(() => {
      const el = document.querySelector('.msg-wrap > .scroll-body')
      return el.scrollHeight - el.scrollTop - el.clientHeight <= 2
    })
    b.say('The next reply should be visible.')
    const last = pane.getByText('The next reply should be visible.')
    await last.waitFor()
    await settled(page)
    assert.ok(await bottom(pane))

    await last.evaluate(el => getSelection().selectAllChildren(el))
    const atSelection = await top(pane)
    b.say('Another reply while text is selected.')
    await pane.getByText('Another reply while text is selected.').waitFor()
    await settled(page)
    await closeTo(top(pane), atSelection)
    assert.match(await page.evaluate(() => getSelection().toString()), /next reply/)
  })

  for (const partial of [false,true]) test(device + ' · hold the same line across a late image ' +
      (partial ? 'partly in view' : 'above the screen') + ', a stream update and a fresh snapshot', async t => {
    const {page, open, root, b} = await setup(t, engine, desktop, 'block')
    let release
    const gate = new Promise(resolve => { release = resolve })
    t.after(release)
    for (const name of ['one','two','slow']) fs.writeFileSync(path.join(root, name+'.svg'),picture)
    await page.route(/slow\.svg/, async route => {
      await gate
      await route.fulfill({ contentType:'image/svg+xml', body:picture })
    })
    b.say('Pictures [First]('+root+'/one.svg) [Second]('+root+'/two.svg)')
    b.say('Photo that arrives late [Late]('+root+'/slow.svg)')
    for (let i=0; i<16; i++) b.say('Paragraph ' + i + ' in a long reply. There are several more notes below.')
    await open(b.id)
    const pane = page.locator('.msg-wrap > .scroll-body')
    await pane.locator('.img-gal-next').click()
    await page.waitForFunction(() => document.querySelector('.img-gal-img')?.naturalWidth > 0)
    const label = 'Paragraph ' + (partial ? 0 : 1) + ' in a long reply.'
    const line = pane.getByText(label)
    await line.evaluate(el => el.scrollIntoView({block:'start'}))
    if (partial) await pane.evaluate(el => el.scrollTop -= 110)
    await settled(page)
    const before = await y(line)
    const height = await pane.evaluate(el => el.scrollHeight)
    release()
    await page.waitForFunction(() => document.querySelector('.img-gal-img[src*="slow.svg"]')?.naturalWidth > 0)
    await settled(page)
    assert.ok(await pane.evaluate(el => el.scrollHeight) > height + 60)
    await closeTo(y(line),before)

    const node = await line.elementHandle()
    const thumb = await pane.locator('.img-gal-thumb').last().elementHandle()
    await line.evaluate(el => getSelection().selectAllChildren(el))
    b.say('An update arrived while reading.')
    await pane.getByText('An update arrived while reading.').waitFor()
    const snapshot = page.waitForResponse(r => r.url().includes('/sessions/'+b.id+'/messages?'))
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await (await snapshot).finished()
    await settled(page)
    assert.ok(await line.evaluate((el,original) => el === original, node))
    assert.ok(await thumb.evaluate(el => el.isConnected))
    assert.ok((await page.evaluate(() => getSelection().toString())).includes(label))
    assert.equal(await pane.locator('.img-gal-counter').textContent(),'2 / 2')
    await closeTo(y(line),before)
    await page.getByTestId('connection-bar').waitFor({ state: 'hidden' })
    await settled(page)
    await closeTo(y(line),before)
  })
}

for (const engine of ['webkit','chromium']) {
  test(engine + ' · more tool calls leave an open step and the selected activity picture in place', async t => {
    const {page, open, root, b} = await setup(t, engine, false, 'block')
    const file = path.join(root,'.codex','sessions','rollout-'+b.externalId+'.jsonl')
    function inspect(name) {
      const image = path.join(root, name+'.svg')
      fs.writeFileSync(image,picture)
      const rows = [
        { type:'function_call', call_id:name, name:'view_image', arguments:JSON.stringify({path:image}) },
        { type:'function_call_output', call_id:name, output:'Inspected' },
      ]
      fs.appendFileSync(file, rows.map(payload => JSON.stringify({
        type:'response_item', timestamp:new Date().toISOString(), payload,
      }) + '\n').join(''))
    }
    inspect('first')
    inspect('second')
    await open(b.id)
    const activity = page.locator('.activity-wrap')
    await activity.locator('.activity-summary').tap()
    const step = activity.locator('.tool-card').first()
    await step.locator('summary').first().tap()
    await activity.locator('.img-gal-next').tap()
    const stage = await activity.locator('.img-gal-img').elementHandle()
    inspect('third')
    await activity.locator('.activity-count').filter({ hasText:'3 steps' }).waitFor()
    await settled(page)
    assert.ok(await step.evaluate(el => el.open))
    assert.ok(await stage.evaluate(el => el.isConnected && el.src.includes('second.svg')))
    assert.equal(await activity.locator('.img-gal-counter').textContent(),'2 / 3')
  })

  test(engine + ' · another match does not pull the reader back to a search hit', async t => {
    const {page, open, b, touch} = await setup(t, engine, false, 'block')
    for (let i=0; i<40; i++) b.say('Entry ' + i + (i===20 ? ' with the search term' : ' in the history'))
    await open(b.id)
    const pane = page.locator('.msg-wrap > .scroll-body')
    await pane.getByText('Entry 39 in').waitFor()
    await touch('Chat actions')
    await touch('Find in chat')
    await page.getByLabel('Find in this chat').fill('search term')
    const hit = pane.locator('.match-focus')
    await hit.waitFor()
    await pane.evaluate(el => el.scrollTop += 148)
    await settled(page)
    const before = await top(pane)
    b.say('New entry with the search term')
    await pane.getByText('New entry with the search term').waitFor()
    await settled(page)
    await closeTo(top(pane),before)
    assert.match(await hit.innerText(), /Entry 20/)
    await touch('Next match')
    await pane.locator('.match-focus').filter({ hasText:'New entry' }).waitFor()
  })
}

test('reading earlier history survives prepending a page and a remote user message', async t => {
  const { page, open, b, button } = await setup(t, 'chromium')
  for (let i = 0; i < 140; i++) b.say('History row ' + i + ' with some extra detail.', i % 2 ? 'assistant' : 'user')
  await open(b.id)
  const pane = page.locator('.msg-wrap > .scroll-body')
  await button('Load earlier messages').waitFor()
  await pane.evaluate(el => el.scrollTop = 0)
  await settled(page)
  const first = pane.getByText('History row 20 with')
  const before = await y(first)
  await button('Load earlier messages').click()
  await pane.getByText('History row 0 with').waitFor()
  await settled(page)
  await closeTo(y(first), before)
  b.say('From another browser.', 'user')
  await pane.getByText('From another browser.').waitFor()
  await settled(page)
  await closeTo(y(first), before)
  assert.match(await button('Jump to bottom').innerText(), /1 new/)
})
