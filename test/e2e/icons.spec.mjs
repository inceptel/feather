import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './mobileFixture.mjs'

const shape = node => node.querySelector('svg').getAttribute('class')

for (const engine of ['webkit','chromium']) {
  test(engine + ' · changing an icon follows the chat through its menu, search, a reload and reset',async t => {
    const {page,a,open,touch,button} = await setup(t,engine)
    await page.setViewportSize({width:320,height:640})
    const row = page.locator('.library-item').filter({ hasText:'Story plan' })
    await open()
    const original = await row.locator('.topic').evaluate(shape)
    await row.locator('.hit-row').tap()
    await page.locator('.composer-input:enabled').fill('keep this draft')
    await page.locator('.chat-info .chat-symbol').waitFor()
    assert.equal(await page.locator('.chat-info').evaluate(shape),original)
    await touch('Chat actions')
    const bounds = await button('Name and icon').locator('svg').boundingBox()
    assert.ok(bounds && bounds.x < 45)
    await touch('Name and icon')
    const choices = page.locator('.icon-grid button')
    await choices.first().waitFor()
    assert.equal(await button('Automatic').getAttribute('aria-pressed'),'true')
    assert.ok(await choices.evaluateAll(buttons=>buttons.length>=60 && buttons.every(b=>{
      const r=b.getBoundingClientRect()
      return r.width>=44 && r.height>=44 && r.left>=0 && r.right<=innerWidth
    })))
    await touch('Rocket')
    await touch('Save')
    await page.locator('.chat-info .lucide-rocket').waitFor()
    assert.equal(await page.locator('.composer-input').inputValue(),'keep this draft')
    await touch('Chat actions')
    await button('Name and icon').locator('.lucide-rocket').waitFor()
    await touch('Close menu')
    await touch('Chats')
    await page.locator('.library-rows .topic .lucide-rocket').waitFor()
    await row.getByText('Draft',{exact:true}).waitFor()
    assert.equal(await page.locator('.library-rows').getByText('Draft',{exact:true}).count(),1)
    await page.getByLabel('Search chats and messages').fill('Story')
    await row.locator('.lucide-rocket').waitFor()
    await page.reload({waitUntil:'domcontentloaded'})
    await row.locator('.lucide-rocket').waitFor()
    await row.locator('.hit-row').tap()
    await page.locator('.chat-info .lucide-rocket').waitFor()
    assert.equal(new URL(page.url()).hash,'#'+a.id)
    await touch('Chat actions')
    await touch('Name and icon')
    assert.equal(await button('Rocket').getAttribute('aria-pressed'),'true')
    await touch('Automatic')
    await touch('Save')
    await page.locator('.icon-picker').waitFor({state:'detached'})
    assert.equal(await page.locator('.chat-info').evaluate(shape),original)
    assert.equal(await page.locator('.composer-input').inputValue(),'keep this draft')
  })
}

test('Similar names use different symbols, hue only follows the agent, and reordering preserves shape',async t => {
  const {page,open} = await setup(t,'chromium')
  const rows = [
    ['Oscar plans for animation','codex'], ['Video ideas','codex'], ['Persistent films','codex'],
    ['Film awards','claude'], ['Film A','claude'], ['Film B','omp'], ['Film C','agy'],
  ].map(([title,agent],index)=>({title,agent,id:randomUUID(),cwd:'/',hasTmux:index===0,updatedAt:new Date().toISOString()}))
  await page.route('**/api/sessions?*',r=>r.fulfill({ json:{ sessions:rows } }))
  await open()
  async function read() {
    await page.locator('.library-item').nth(rows.length-1).waitFor()
    return page.locator('.topic').evaluateAll(list=>list.map(el=>({
      icon:el.querySelector('svg').getAttribute('class'), live:!!el.querySelector('i'),
      color:getComputedStyle(el).color, background:getComputedStyle(el).backgroundColor,
    })))
  }
  const first=await read()
  assert.equal(new Set(first.map(r=>r.icon)).size,rows.length)
  assert.equal(new Set(first.map(r=>r.color)).size,4)
  assert.equal(new Set(first.map(r=>r.background)).size,4)
  assert.equal(first[0].color,first[1].color)
  assert.equal(first[0].color,first[2].color)
  assert.equal(first[3].color,first[4].color)
  assert.deepEqual(first.map(r=>r.live),rows.map(r=>r.hasTmux))
  rows.reverse()
  await page.reload({waitUntil:'domcontentloaded'})
  assert.deepEqual(await read(),first.toReversed())
})

test('Unavailable storage leaves the library usable and the picker reports an unsaved choice',async t=>{
  const {page,open,touch} = await setup(t,'chromium')
  await page.addInitScript(()=>{
    const write=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value) {
      if (key.startsWith('feather.mobile.icons.')) throw new DOMException('Full','QuotaExceededError')
      return write.call(this,key,value)
    }
  })
  await open()
  const row=page.locator('.library-item').filter({hasText:'Story plan'})
  const original=await row.locator('.topic').evaluate(shape)
  await row.locator('.hit-row').tap()
  await page.locator('.composer-input:enabled').waitFor()
  await touch('Chat actions')
  await touch('Name and icon')
  await touch('Trophy')
  await touch('Save')
  await page.locator('.icon-picker [role=alert]').waitFor()
  await touch('Close menu')
  assert.equal(await page.locator('.chat-info').evaluate(shape),original)
})
