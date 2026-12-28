import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

for (const desktop of [false,true]) test('Inbox list clock advances without another request · '+(desktop?'desktop':'phone'), async t => {
  const {page,open}=await setup(t,'chromium',desktop)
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

for (const engine of ['webkit','chromium']) test(engine+' · Inbox snooze keeps its card and resets when dismissed',async t=>{
  const { page,open,button }=await setup(t,engine,true)
  const card={id:'map',kind:'update',headline:'Ready for review',chatTitle:'Coastal walk',body:'Map updated',createdAt:Date.now()}
  await page.route(/\/api\/inbox(\?.*)?$/,route=>route.fulfill({json:{unread:0,cards:[card]}}))
  await open('inbox')
  await page.locator('.mailbox .hit-row').first().waitFor()
  const sheet=page.getByRole('dialog',{name:'Snooze until'})
  assert.equal(await page.locator('.mailbox-tabs button svg').count(),3)
  assert.equal(await page.locator('.mailbox-tabs > .glide').count(),1)
  const offset=await page.locator('.topbar').evaluate(el=>{
    const title=el.querySelector('strong').getBoundingClientRect(), header=el.getBoundingClientRect()
    return (title.left+title.right-header.left-header.right)/2
  })
  assert.ok(Math.abs(offset)<1)
  await page.keyboard.press('s')
  await sheet.getByText('Coastal walk',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'huh',exact:true}).count(),0)
  assert.equal(await page.getByRole('button',{name:/Move to List|Lists/}).count(),0)
  assert.equal(await sheet.locator('.snooze-icon svg').count(),8)
  await sheet.getByText('Pick Date').click()
  const date=sheet.locator('input[type=datetime-local]')
  await date.waitFor()
  await button('Cancel snooze').click()
  await sheet.waitFor({state:'detached'})
  await page.keyboard.press('s')
  await sheet.waitFor()
  assert.equal(await date.count(),0)
  await page.keyboard.press('Escape')
  await sheet.waitFor({state:'detached'})
  await button('Archive all updates').waitFor()
  assert.equal(await button('Zero').count(),0)
})
