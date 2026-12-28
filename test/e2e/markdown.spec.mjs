import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './conversationFixture.mjs'

const asset = /\/assets\/(katex|syntax)-[^/]+\.(?:css|js)$/
const code = '~~~js\nconst sign = "<b>";\n~~~'
const math = 'The distance is $\\sqrt{x^2+y^2}$.'
const top = line => line.evaluate(el => el.getBoundingClientRect().top)
const settled = page => page.evaluate(async () => {
  await document.fonts.ready
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
})

for (const [engine, first] of [['webkit', 'katex'], ['chromium', 'syntax']]) {
  test(engine + ' · only fetch the needed formatter and lay out each new reply once', async t => {
    const { page, open, a, compose } = await setup(t, engine)
    const requests = []
    const gate = Promise.withResolvers()
    t.after(() => gate.resolve())
    await page.route(asset, async route => {
      const url = route.request().url()
      requests.push(asset.exec(url)[1])
      if (url.endsWith('.js')) await gate.promise
      await route.continue()
    })
    a.say('Tickets are $5 each or $12 for three. Use `notes`.\n\n~~~text\n$x$\n~~~')
    a.say('A fixed point')
    await open(a.id)
    const anchor = page.getByText('A fixed point', { exact:true })
    await anchor.waitFor()
    await settled(page)
    assert.deepEqual(requests, [])
    const y = await top(anchor)
    const next = page.waitForRequest(req => asset.test(req.url()) && req.url().endsWith('.js'))
    a.say(first === 'katex' ? math : code)
    await next
    assert.ok(requests.every(name => name === first))
    assert.equal(await page.locator('.msg-assistant').count(), 2)
    await compose.fill('Keep this draft')
    gate.resolve()
    const colored = page.locator('.hljs-keyword')
    const equation = page.locator('.katex')
    await (first === 'katex' ? equation : colored).first().waitFor()
    await settled(page)
    assert.ok(requests.every(name => name === first))
    assert.equal(await top(anchor), y)
    a.say(first === 'katex' ? code : math)
    await colored.first().waitFor()
    await equation.first().waitFor()
    await settled(page)
    assert.deepEqual([...new Set(requests)].sort(), ['katex','syntax'])
    assert.equal(await top(anchor), y)
    assert.equal(await compose.inputValue(), 'Keep this draft')
    assert.match(await page.locator('.markdown pre code.hljs').textContent(), /"<b>"/)
    assert.equal(await page.locator('.markdown pre b').count(), 0)
    assert.equal(await page.locator('.code-copy-btn').count(), 2)
    assert.match(await equation.first().evaluate(el => getComputedStyle(el).fontFamily), /KaTeX/)
  })
}

test('an offline formatter leaves readable source, the next answer and the composer intact', async t => {
  const { page, open, a, compose } = await setup(t, 'chromium')
  await page.route(asset, route => route.abort())
  a.say(math + '\n\n' + code)
  a.say('Still here')
  await open(a.id)
  await page.getByText('Still here').waitFor()
  assert.match(await page.locator('.markdown pre').textContent(), /const sign = "<b>"/)
  assert.match(await page.locator('.msg-assistant').first().textContent(), /sqrt/)
  await compose.fill('This still works')
  assert.equal(await compose.inputValue(), 'This still works')
})
