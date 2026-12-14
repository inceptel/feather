import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './mobileFixture.mjs'

for (const engine of ['webkit','chromium']) {
  test(engine+' · the configured agent comes first even after visiting a different conversation', async t => {
    const {page,open,touch,a}=await setup(t,engine,false,"block")
    let available=true
    await page.route('**/api/agents', route => route.fulfill({ headers:{'cache-control':'no-store'}, json:{
      defaultAgent:'claude',
      agents:[{id:'omp',label:'OMP',available:true},{id:'codex',label:'Codex',available:true},{id:'claude',label:'Claude',available}]
    }}))
    await open(a.id)
    await page.locator('.chat-column .msg-assistant').waitFor()
    await open('search')
    await page.locator('.library-item').first().waitFor()
    for (const agent of ['Claude','Codex']) {
      await touch('New chat')
      await page.getByText('Suggested').waitFor()
      const first=await page.locator('dialog .menu-line').first().innerText()
      assert.match(first,new RegExp(agent,'i'))
      assert.match(first,/Suggested/i)
      await touch('Close menu')
      await page.locator('dialog').waitFor({state:'detached'})
      available=false
    }
  })
}
