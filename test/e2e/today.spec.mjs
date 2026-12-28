import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

for (const engine of ['chromium','webkit']) test(engine+' · Today takes the Inbox place in the dock and opens chats in the app', async t => {
  const {page,a,open,touch,button}=await setup(t,engine)
  await open()
  const dock=page.locator('.phone-dock')
  await dock.waitFor()
  assert.deepEqual(await dock.locator('button').evaluateAll(b=>b.map(x=>x.getAttribute('aria-label'))),['Chats','Today','Ask','Tabs','More'])
  await dock.locator('.count').getByText('2',{exact:true}).waitFor() // counted before the page is ever opened
  await touch('Today')
  const frame=page.frameLocator('iframe.today-view')
  await frame.getByRole('heading',{name:'Today'}).waitFor()
  assert.ok(await page.locator('iframe.today-view').isVisible())
  await touch('More')
  await page.getByRole('heading',{name:'More'}).waitFor()
  assert.equal(await page.locator('iframe.today-view').isVisible(),false)
  await page.getByText('Phone alerts').tap()
  await frame.getByText('#alerts').waitFor()
  await touch('Today') // a second tap goes back to its front page
  await frame.locator('#part').filter({hasText:/^$/}).waitFor({state:'attached'})
  const today=page.frames().find(f=>f.url().includes('/today/'))
  await today.evaluate(()=>parent.postMessage({full:true},location.origin))
  await dock.waitFor({state:'hidden'})
  await page.evaluate(id=>{location.hash=id},a.id) // an alert opens a chat while a film fills the screen
  await page.locator('.phone-dock[aria-label=Conversation]').waitFor()
  await page.evaluate(()=>{location.hash='today'})
  await dock.waitFor({state:'hidden'})
  await today.evaluate(()=>parent.postMessage({full:false},location.origin))
  await dock.waitFor()
  await today.evaluate(id=>parent.postMessage({open:'#'+id},location.origin),a.id)
  await page.locator('.chat-column .msg-assistant').first().waitFor()
  await open('inbox') // old links still land somewhere useful
  await button('Today').and(page.locator('[aria-current=page]')).waitFor()
})
