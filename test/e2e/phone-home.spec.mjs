import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './mobileFixture.mjs'

test('Pinned chats, Continue and days never repeat a chat. Search includes hidden chats.',async t=>{
  const { page, open, touch, a, b } = await setup(t,'chromium',false,'block')
  const rows = [
    { title:'Daily scan', automated:true },
    { title:'Map worker', isSidecarPeer:true },
    { title:'Ordinary' },
    { title:'Last opened', id:a.id },
    { title:'Favourite', id:b.id, hasTmux:true },
  ].map(row=>({ id:randomUUID(), agent:'codex', updatedAt:new Date().toISOString(), ...row }))
  await page.route(/\/api\/sessions\?/,route=>route.fulfill({ json:{ sessions:
    new URL(route.request().url()).searchParams.get('q') ? [] : rows } }))
  await page.route('**/api/chat-pins',route=>route.fulfill({ json:{ [b.id]:{ pinned:true } } }))
  await page.addInitScript(recent=>{
    localStorage.setItem('feather.mobile.workspace.1',JSON.stringify({groups:[],recent}))
  },[rows[0].id,rows[1].id,b.id,a.id])
  await open()
  const titles = page.locator('.hit-title strong')
  await page.getByRole('heading',{ name:'Pinned',exact:true }).waitFor()
  assert.deepEqual(await titles.allTextContents(),['Favourite','Last opened','Ordinary'])
  await page.getByText('Live',{exact:true}).waitFor()
  assert.deepEqual(await page.locator('.library-rows h2').allTextContents(),['Pinned','Continue','Today'])
  await page.getByLabel('Search chats and messages').fill('worker')
  await page.getByText('Map worker',{exact:true}).waitFor()
  assert.deepEqual(await titles.allTextContents(),['Map worker'])
  await touch('Clear search')
  await touch('Show automated and helper chats')
  assert.deepEqual(await titles.allTextContents(),['Favourite','Last opened','Daily scan','Map worker','Ordinary'])
  await touch('Chats')
  assert.deepEqual(await titles.allTextContents(),['Favourite','Last opened','Ordinary'])
  await touch('More')
  assert.deepEqual(await page.locator('.more .menu-line > span:first-of-type').evaluateAll(nodes=>
    nodes.map(node=>node.firstChild.textContent)),[
    'Phone alerts','Usage','Font','Bump keyboard','Longer jobs in sidecars','Archived chats','Wiki','Jobs','Files','Report a bug','Full layout',
  ])
  await page.getByTestId('keyboard-bump-toggle').tap()
  await page.getByTestId('keyboard-bump-slider').waitFor()
  await touch('Turn off')
  await page.getByTestId('keyboard-bump-slider').waitFor({state:'detached'})
})

for (const engine of ['webkit','chromium']) {
  test(engine+' · with many open files the last action scrolls clear of the home indicator',async t=>{
    const { page, a, open, touch, button } = await setup(t,engine)
    const tabs = Array.from({length:8},(_,i)=>({
      id:randomUUID(), kind:'file', target:'/documents/map-'+i+'.md', title:'Map '+i,
    }))
    await page.addInitScript(group=>{
      localStorage.setItem('feather.mobile.workspace.1',JSON.stringify({groups:[group]}))
    },{id:a.id,tabs})
    await open(a.id)
    // Mobile browser emulation does not supply a physical safe-area inset.
    await page.locator('.phone').evaluate(el=>el.style.setProperty('--bottom','34px'))
    for(const viewport of [{width:390,height:844},{width:320,height:568}]) {
      await page.setViewportSize(viewport)
      await touch('Chat actions')
      const sheet = page.locator('.chat-menu .sheet-inner')
      await sheet.waitFor()
      await sheet.evaluate(el=>Promise.all(el.parentElement.getAnimations().map(a=>a.finished)))
      assert.equal(await sheet.locator('.tab-child').count(),tabs.length)
      assert.ok((await button('Archive chat').boundingBox()).y>=viewport.height)
      const scroll = await sheet.evaluate(el=>{
        el.scrollTop=el.scrollHeight
        return {offset:el.scrollTop,overflow:getComputedStyle(el).overflowY}
      })
      assert.match(scroll.overflow,/auto|scroll/)
      assert.ok(scroll.offset>0)
      const last = await button('Archive chat').boundingBox()
      assert.ok(last.height>=44 && last.y+last.height<=viewport.height-34)
      await touch('Archive chat')
      await button('Tap again to archive. The transcript is kept.').waitFor()
      await touch('Close menu')
      await sheet.waitFor({state:'detached'})
    }
  })
}
