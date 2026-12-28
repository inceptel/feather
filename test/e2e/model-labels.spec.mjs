import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'

async function sessions(ui) {
  const {a,b,page,root}=ui
  const rows=[a,b].map(({id},i)=>({
    id,agent:'codex',title:i?'Second project':'Story plan for autumn',cwd:root,updatedAt:new Date().toISOString(),
    hasFrontPage:!!i,hasLinks:!i,isActive:true,hasTmux:true,autopilot:null,
  }))
  await page.route(/\/api\/sessions\?/,r=>{
    const id=new URL(r.request().url()).searchParams.get('id')
    return r.fulfill({json:{sessions:rows.filter(s=>!id||id===s.id)}})
  })
}

for(const [engine,desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  test(engine+(desktop?' desktop':' phone')+' · live models follow changes without losing a draft',async t=>{
    const ui=await setup(t,engine,desktop,'block')
    const {open,page,button,a,b}=ui
    await sessions(ui)
    const row=desktop?'.sidebar .chat-row':'.phone .library-item'
    const header=desktop?'.topbar-title':'.phone .chat-info'
    const label=page.locator(header+' .model-label')
    const calls=[]
    const primary={model:'gpt-6.3-astra',effort:'persistent',source:'terminal'}
    const second={model:'gpt-6.2-sol',effort:'high',source:'session'}
    await page.route('**/api/session-models?**',r=>{
      const ids=new URL(r.request().url()).searchParams.get('ids').split(',')
      calls.push(ids)
      return r.fulfill({json:{models:Object.fromEntries(ids.map(id=>[id,id===a.id ? primary : second]))}})
    })
    await open()
    const first=page.locator(row).filter({hasText:'Story plan'})
    await first.waitFor()
    if (desktop) {
      await first.getByText('GPT-6.3-Astra',{exact:true}).waitFor()
      await page.locator(row).filter({hasText:'Second project'}).getByText('GPT-6.2-Sol',{exact:true}).waitFor()
      assert.ok(calls.some(ids=>ids.includes(a.id)&&ids.includes(b.id)))
    } else {
      assert.equal(await page.locator(row+' .model-label').count(),0)
      assert.deepEqual(calls,[])
    }
    await first.getByText('Story plan for autumn',{exact:true}).click()
    await label.getByText('persistent',{exact:true}).waitFor()
    assert.equal(await label.getAttribute('title'),'Current model · gpt-6.3-astra · persistent')
    assert.ok(page.url().endsWith('#'+a.id))
    await page.locator('.composer-input:enabled').fill('keep this draft')
    for (const width of desktop?[910,1260]:[320,375,390,430]) {
      await page.setViewportSize({width,height:800})
      assert.ok(await label.evaluate(el=>{
        const area=el.closest('.topbar,.conversation-head').getBoundingClientRect()
        const bounds=el.getBoundingClientRect()
        return bounds.left>=0 && bounds.right<=innerWidth && bounds.bottom<=area.bottom &&
          [el,...el.children].every(node=>node.scrollWidth<=node.clientWidth+1)
      }),'clipped model at '+width)
    }
    primary.effort='xhigh'
    if (desktop) await page.getByRole('button',{name:'Links',exact:true}).last().click()
    else { await button('Chat actions').tap(); await button('Files').tap() }
    await button('Chat').click()
    await label.getByText('xhigh',{exact:true}).waitFor()
    assert.equal(await page.locator('.composer-input').inputValue(),'keep this draft')
    assert.equal(await label.getByText('persistent',{exact:true}).count(),0)
    if (!desktop) assert.deepEqual([...new Set(calls.flat())],[a.id])
    assert.ok(!calls.flat().includes(a.externalId))
  })
}

test('A sleeping chat uses its own last model through the real API, including aliased Codex sessions',async t=>{
  const {page,open,a,root,base}=await setup(t,'webkit',false,'block')
  const file=path.join(root,'.codex','sessions','rollout-'+a.externalId+'.jsonl')
  fs.appendFileSync(file,JSON.stringify({type:'turn_context',payload:{model:'gpt-6.3-astra',effort:'xhigh'}})+'\n')
  await open(a.id)
  await page.locator('.chat-info').getByText('Last GPT-6.3-Astra',{exact:true}).waitFor()
  const response=await fetch(base+'/api/session-models?ids='+a.id)
  assert.equal(response.headers.get('cache-control'),'no-store')
  assert.deepEqual((await response.json()).models,{[a.id]:{model:'gpt-6.3-astra',effort:'xhigh',source:'last'}})
  assert.equal((await fetch(base+'/api/session-models?ids=bad-id')).status,400)
})

test('Model requests do not block history. Late results cannot label another chat',async t=>{
  const ui=await setup(t,'chromium',false,'block')
  const {page,open,a,b,button}=ui
  let release
  const pending=new Promise(resolve=>{release=resolve})
  await page.route('**/api/session-models?**',async r=>{
    const id=new URL(r.request().url()).searchParams.get('ids').split(',')[0]
    if (id===a.id) await pending
    return r.fulfill({json:{models:{[id]:{model:id===a.id?'gpt-6.3-astra':'gpt-6.2-sol',source:'session'}}}})
  })
  const waiting=page.waitForRequest(r=>r.url().includes('session-models?ids='+a.id))
  await open(a.id)
  await waiting
  await page.locator('.composer-input:enabled').waitFor()
  await page.locator('.scroll-body').getByText('Please collect the notes.').first().waitFor()
  assert.equal(await page.locator('.chat-info .model-label').count(),0)
  await button('Chats').tap()
  await page.locator('.library-item').getByText('Second project',{exact:true}).tap()
  await page.locator('.chat-info').getByText('GPT-6.2-Sol',{exact:true}).waitFor()
  release()
  await page.waitForTimeout(100)
  assert.ok(page.url().endsWith('#'+b.id))
  assert.equal(await page.locator('.chat-info .model-name').textContent(),'GPT-6.2-Sol')
})
