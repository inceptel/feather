import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

test('the verified personal typing service has just one switch, even when chat helpers are available',async t=>{
  const {a,page,button,open}=await setup(t,'chromium',false,'block',0,true)
  await page.route('**/feather-typing/available',route=>route.fulfill({json:{enabled:true}}))
  await page.route('**/api/health',route=>route.fulfill({json:{capabilities:{typing:true}}}))
  await open(a.id)
  await button('Turn off AI autocorrect').waitFor()
  await button('Chat actions').tap()
  await button('Chat helpers').tap()
  const dialog=page.getByRole('dialog',{name:'Chat helpers'})
  await dialog.getByText(/AI button beside the message box/).waitFor()
  assert.equal(await dialog.getByRole('checkbox',{name:/Live AI autocorrect/}).count(),0)
  assert.equal(await dialog.getByRole('checkbox',{name:/Longer jobs/}).count(),1)
  await button('Done').tap()
  await button('Turn off AI autocorrect').tap()
  await button('Turn on AI autocorrect').waitFor()
})
