import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './mobileFixture.mjs'

test('opening a chat loads only the saved web font, including Roboto Slab', async t => {
  const { page, open, a } = await setup(t, 'chromium', true, 'block')
  const fonts = []
  page.on('request', request => {
    if (request.resourceType() === 'font') fonts.push(new URL(request.url()).pathname)
  })
  await page.addInitScript(() => localStorage.setItem('feather.font.1', 'Roboto Slab'))
  await open(a.id)
  await page.locator('.composer-input').waitFor()
  await page.evaluate(() => document.fonts.ready)
  assert.equal(fonts.length, 1)
  assert.match(fonts[0], /roboto-slab-latin-wght-normal-.+\.woff2$/)
  assert.equal(await page.evaluate(() => document.fonts.check('16px "Roboto Slab"')), true)
})

test('a saved font that is no longer installed quietly uses the default', async t => {
  const { page, open, a, button } = await setup(t, 'webkit', false, 'block')
  await page.addInitScript(() => localStorage.setItem('feather.font.1', 'Absent Demo Font'))
  await open(a.id)
  await button('Chats').tap()
  await button('More').tap()
  await button('Font').tap()
  const current = page.getByRole('radio', { checked:true })
  assert.match(await current.textContent(), /New York/)
  assert.equal(await page.locator('.font-note').count(), 0)
  assert.equal(await page.evaluate(() => localStorage.getItem('feather.font.1')), 'Absent Demo Font')
  for (const name of ['Inter', 'Lora', 'JetBrains Mono', 'Atkinson Hyperlegible Next', 'Newsreader', 'Roboto Slab']) {
    assert.equal(await page.getByRole('radio', { name, exact:true }).count(), 1)
  }
})

test('font listing needs a separate click, and a denied request leaves the local picker usable',async t=>{
  const {page,open,a,button}=await setup(t,'chromium',true,'block')
  const shared=[]
  page.on('request',req=>{
    if ((req.url()+' '+(req.postData()||'')).includes('DemoPrivateFamily'))shared.push(req.method())
  })
  await page.addInitScript(()=>{
    window.fontQueries=[]
    Object.defineProperty(window,'queryLocalFonts',{configurable:true,value:async()=>{
      window.fontQueries.push(navigator.userActivation.isActive)
      if(window.fontQueries.length===1)throw new DOMException('Denied','NotAllowedError')
      return [{family:'DemoPrivateFamily'},{family:'DemoPrivateFamily'}]
    }})
  })
  await open(a.id)
  await button('Settings').click()
  await button('Font').click()
  const search=page.getByRole('searchbox',{name:'Search fonts'})
  await search.fill('Inter')
  await page.getByRole('radio',{name:'Inter',exact:true}).click()
  assert.equal(await page.evaluate(()=>localStorage.getItem('feather.font.1')),'Inter')
  await search.fill('')
  const queries=()=>page.evaluate(()=>window.fontQueries)
  assert.deepEqual(await queries(),[])
  const list=button('Show every font on this computer')
  await list.click()
  await page.locator('.font-note[role="status"]').waitFor()
  assert.deepEqual(await queries(),[true])
  await list.click()
  await search.fill('DemoPrivateFamily')
  const choice=page.getByRole('radio',{name:'DemoPrivateFamily',exact:true})
  await choice.waitFor()
  assert.equal(await choice.count(),1)
  await choice.click()
  assert.deepEqual(await queries(),[true,true])
  await button('Close fonts').click()
  await page.reload({waitUntil:'domcontentloaded'})
  await page.locator('.composer-input').waitFor()
  assert.equal(await page.evaluate(()=>localStorage.getItem('feather.font.1')),'DemoPrivateFamily')
  assert.deepEqual(await queries(),[])
  assert.deepEqual(shared,[])
})

for(const [engine,desktop] of [['webkit',false],['chromium',true]]) {
  test(engine+' · keep the full standalone agent name in the header and menu',async t=>{
    const {page,open,a,button}=await setup(t,engine,desktop,'block')
    const agents=[{id:'agy',label:'Gemini Neon agy 1.2.3',available:true,color:'gold'}]
    await page.route('**/api/agents',route=>route.fulfill({json:{agents,defaultAgent:'agy'}}))
    await page.route(/\/api\/sessions\?/,route=>route.fulfill({json:{sessions:[{
      id:a.id,title:'Demo map and route notes for the walk from the harbor',agent:'agy',cwd:'/demo',updatedAt:new Date().toISOString(),isActive:false,hasFrontPage:false,autopilot:null,
    }]}}))
    if(desktop)await page.setViewportSize({width:1440,height:900})
    await open(a.id)
    await page.locator(desktop?'.topbar':'.chat-harness').filter({hasText:'Gemini Neon'}).first().waitFor()
    if(desktop){
      await page.locator('.chat-row .badge-agy').filter({hasText:'Gemini Neon'}).first().waitFor()
      const title=await page.locator('.topbar-title').boundingBox()
      const actions=await page.locator('.topbar-actions').boundingBox()
      assert.ok(title.width>0 && title.x+title.width<=actions.x, 'chat title must leave space for the actions')
      const trigger=page.locator('.new-btn')
      await trigger.click()
      const item=page.getByRole('menuitem',{name:/Gemini Neon/})
      await item.waitFor()
      assert.match(await item.innerText(),/v1\.2\.3/)
      await trigger.press('ArrowDown')
      assert.equal(await item.evaluate(el=>document.activeElement===el),true)
      await item.press('Escape')
      await item.waitFor({state:'hidden'})
      assert.equal(await trigger.evaluate(el=>document.activeElement===el),true)
    }else{
      await button('Chats').tap()
      await page.locator('.library-item').filter({hasText:'Gemini Neon'}).first().waitFor()
      await button('New chat').tap()
      await page.locator('dialog .ai-row').filter({hasText:'Gemini Neon'}).waitFor()
    }
  })
}
