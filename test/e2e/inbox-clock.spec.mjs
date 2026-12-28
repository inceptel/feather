import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

for (const desktop of [false,true]) test('Inbox list clock advances without another request · '+(desktop?'desktop':'phone'), async t => {
  const {page,open}=await setup(t,'chromium',desktop,'allow',0,desktop) // where Today is served, a phone shows that instead
  let loads=0
  const started=Date.now()-62000
  await page.route(/\/api\/inbox(\?.*)?$/,r=>{
    loads++
    return r.fulfill({json:{unread:0,cards:[{id:'one',kind:'update',headline:'Checking references',body:'In progress',createdAt:started,liveActivity:{working:true,since:started}}]}})
  })
  await open('inbox')
  const pill=page.getByTestId('row-working-pill')
  await pill.waitFor({timeout:6000})
  const first=await pill.textContent()
  const n=loads
  assert.match(first,/1m \d+s/)
  await page.waitForFunction(text=>document.querySelector('[data-testid=row-working-pill]')?.textContent!==text,first,{timeout:4000})
  assert.equal(loads,n)
  assert.ok(await pill.isVisible())
})
