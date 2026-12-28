import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './mobileFixture.mjs'
import { edges, shortScreen } from './shortScreen.mjs'

test('Pinned chats precede one activity list. Opening keeps an unnamed chat visible. Search includes hidden chats.',async t=>{
  const { page, open, touch, a, b } = await setup(t,'chromium',false,'block')
  const rows = [
    { title:'Daily scan', automated:true },
    { title:'Map worker', isSidecarPeer:true },
    { title:'Ordinary' },
    { title:'Last opened', id:a.id, cwd:'/projects/Workshop' },
    { title:'12345678', cwd:'/projects/Trail' },
    { title:'87654321', cwd:'/projects/Park' },
    { title:'Favourite', id:b.id, hasTmux:true },
  ].map(row=>({ id:randomUUID(), agent:'codex', updatedAt:new Date().toISOString(), ...row }))
  await page.route(/\/api\/sessions\?/,route=>route.fulfill({ json:{ sessions:
    new URL(route.request().url()).searchParams.get('q') ? [] : rows } }))
  await page.route('**/api/chat-pins',route=>route.fulfill({ json:{ [b.id]:{ pinned:true } } }))
  const tabs=Array.from({ length:53 },(_,i)=>({id:randomUUID(),kind:'file',target:'/maps/'+i,title:'Trailhead '+i}))
  await page.addInitScript(ws=>{
    localStorage.setItem('feather.mobile.workspace.1',JSON.stringify(ws))
  },{groups:[{id:a.id,tabs}],recent:[rows[0].id,rows[1].id,b.id,a.id,rows[4].id],seen:{[a.id]:1}})
  await open()
  const titles = page.locator('.hit-title strong')
  await page.getByRole('heading',{ name:'Pinned',exact:true }).waitFor()
  const ordinary=['Favourite','Ordinary','Last opened','Trail · '+rows[4].id.slice(0,8)]
  assert.deepEqual(await titles.allTextContents(),ordinary)
  assert.equal(await page.locator('.library-item .topic i').count(),1)
  assert.equal(await page.locator('.library-item .age i').count(),1)
  const detail = page.locator('.library-item').filter({hasText:'Last opened'})
  assert.equal(await detail.locator('small').textContent(),'CodexWorkshop')
  assert.equal(await detail.locator('.tab-child').count(),0)
  assert.deepEqual(await page.locator('.library-rows h2').allTextContents(),['Pinned','Today'])
  await page.getByLabel('Search chats and messages').fill('Trailhead 51')
  assert.deepEqual(await titles.allTextContents(),['Last opened'])
  await page.getByLabel('Search chats and messages').fill('worker')
  await page.getByText('Map worker',{exact:true}).waitFor()
  assert.deepEqual(await titles.allTextContents(),['Map worker'])
  await touch('Clear search')
  await touch('Show automated and helper chats')
  assert.deepEqual(await titles.allTextContents(),['Favourite','Daily scan','Map worker',...ordinary.slice(1),'Park · '+rows[5].id.slice(0,8)])
  await touch('Chats')
  assert.deepEqual(await titles.allTextContents(),ordinary)
  await touch('More')
  assert.deepEqual(await page.locator('.more .menu-line > span:first-of-type').evaluateAll(nodes=>
    nodes.map(node=>node.firstChild.textContent)),[
    'Phone alerts','Usage','Font','Bump keyboard','Longer jobs in sidecars','Archived chats','Wiki','Jobs','Files','Report a bug','Computer layout',
  ])
  await page.getByTestId('keyboard-bump-toggle').tap()
  await page.getByTestId('keyboard-bump-slider').waitFor()
  await touch('Turn off')
  await page.getByTestId('keyboard-bump-slider').waitFor({state:'detached'})
})

for (const engine of ['webkit','chromium']) {
  test(engine+' · with many open files the last action scrolls clear of the home indicator',async t=>{
    const { page, a, b, open, touch, button } = await setup(t,engine)
    const tabs = Array.from({length:53},(_,i)=>({
      id:randomUUID(), kind:'file', target:'/documents/map-'+i+'.md', title:'Map '+i,
    }))
    await page.addInitScript(groups=>{
      const key='feather.mobile.workspace.1'
      if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({groups}))
    },[{id:a.id,tabs},{id:b.id,tabs:tabs.slice(0,2)}])
    await open(a.id)
    // Mobile browser emulation does not supply a physical safe-area inset.
    await page.locator('.phone').evaluate(el=>el.style.setProperty('--bottom','34px'))
    for(const viewport of [{width:390,height:844},{width:320,height:568}]) {
      await page.setViewportSize(viewport)
      await touch('Chat actions')
      const sheet = page.locator('.chat-menu .sheet-inner')
      await sheet.waitFor()
      await sheet.evaluate(el=>Promise.all(el.parentElement.getAnimations().map(a=>a.finished)))
      assert.deepEqual(await sheet.locator('.tab-child strong').allTextContents(),['Map 52','Map 51','Map 50'])
      await touch('All 53 open files')
      await button('Close all').waitFor()
      await sheet.evaluate(el=>Promise.all(el.parentElement.getAnimations().map(a=>a.finished)))
      assert.deepEqual(await sheet.locator('.tab-child strong').allTextContents(),tabs.map(t=>t.title).reverse())
      await sheet.locator('.tab-child').last().scrollIntoViewIfNeeded()
      await sheet.evaluate(el=>el.scrollTop=el.scrollHeight)
      const end=await button('Close Map 0').boundingBox()
      assert.ok(end.height>=44 && end.y+end.height<=viewport.height-34)
      await touch('Close menu')
      await sheet.waitFor({state:'detached'})
      await touch('Chat actions')
      await sheet.evaluate(el=>Promise.all(el.parentElement.getAnimations().map(a=>a.finished)))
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
    await touch('Chat actions')
    await touch('All 53 open files')
    await touch('Close Map 18')
    const files=page.locator('.tab-child strong')
    const before=await files.allTextContents()
    assert.equal(before.length,52)
    await shortScreen(page)
    await touch('Close all')
    assert.equal((await edges(page,'.phone-toast'))[1],844 - 82 - 34)
    await touch('Undo')
    await touch('Chat actions')
    await touch('All 52 open files')
    assert.deepEqual(await files.allTextContents(),before)
    await touch('Close all')
    await page.locator('dialog').waitFor({state:'detached'})
    await page.reload({waitUntil:'domcontentloaded'})
    await touch('Chat actions')
    assert.equal(await page.locator('.tab-child').count(),0)
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('feather.mobile.workspace.1')).groups)
    assert.equal(saved.find(g=>g.id===a.id).tabs.length,0)
    assert.equal(saved.find(g=>g.id===b.id).tabs.length,2)
  })
}
