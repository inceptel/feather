import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './mobileFixture.mjs'

for(const engine of ['webkit','chromium']){
  test(engine+' · remaining Codex usage displays before history, survives failure and hides expired readings',async t=>{
    const {open,page}=await setup(t,engine,engine==='chromium','block')
    let unblock
    const gate=new Promise(resolve=>{unblock=resolve})
    let expired=false
    const quota=()=>({observedAt:new Date().toISOString(),windows:[{name:'7d',utilization:0.81,
      resetsAt:new Date(Date.now()+(expired?-1:1)*3600000).toISOString()}]})
    await page.route('**/api/usage/codex',r=>r.fulfill({json:quota()}))
    await page.route('**/api/usage*',async r=>{
      if(r.request().url().includes('usage/codex'))return r.fallback()
      await gate
      return r.fulfill({status:503,json:{error:'No archive'}})
    })
    await open('costs')
    await page.getByText('19% left',{exact:true}).waitFor()
    await page.getByText('81%',{exact:true}).waitFor()
    const meter=page.locator('[aria-label="OpenAI Codex allowance"]')
    assert.match(await meter.innerText(),/Resets .* ET/)
    assert.equal(await meter.evaluate(e=>e.scrollWidth<=e.clientWidth),true)
    unblock()
    await page.getByRole('status').filter({hasText:'refresh the full breakdown'}).waitFor()
    expired=true
    await page.getByRole('button',{name:'Refresh',exact:true}).click()
    await page.getByText(/window ended/).waitFor()
    assert.equal(await page.getByText('19% left',{exact:true}).count(),0)
  })
}
