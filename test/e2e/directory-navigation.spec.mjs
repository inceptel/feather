import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './mobileFixture.mjs'

for (const engine of ['webkit','chromium']) {
  test(engine+' · the post-send directory refresh pauses for navigation and resumes after a cached return', async t=>{
    const {page,open,a,button}=await setup(t,engine,false,'block')
    const reads=[]
    page.on('request',req=>{
      const u=new URL(req.url())
      if ((u.pathname==='/api/sessions' && u.searchParams.get('limit')==='2000') || u.pathname==='/api/session-models') {
        reads.push(u.pathname)
      }
    })
    await page.route('**/api/sessions/*/send',route=>route.fulfill({json:{ok:true}}))
    const models=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api/session-models' && r.ok())
    const initial=models()
    await open(a.id)
    await initial
    const input=page.locator('.composer-input')
    async function send(text) {
      await input.fill(text)
      await button('Send').click()
      await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    }
    await send('Before navigation')
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('beforeunload'))
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
    })
    reads.length=0
    // Span the 500 ms refresh and its 35 ms model lookup.
    await page.waitForTimeout(700)
    assert.deepEqual(reads,[])
    const restored=models()
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await restored
    assert.ok(reads.includes('/api/sessions'))
    reads.length=0
    const next=models()
    await send('After return')
    await next
    assert.ok(reads.includes('/api/sessions'))
  })
}
