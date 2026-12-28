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

const totals=cost=>({requests:3,input:10,output:20,cacheRead:30,cacheWrite:0,cost})
const period=(key,label,cost)=>({key,label,start:'2026-12-18T05:00:00.000Z',end:'2026-12-18T07:00:00.000Z',totals:totals(cost),unpriced:0,
  codexCredits:key==='today'?325:0,byProvider:{claude:totals(cost/2),openai:totals(cost/4),gemini:totals(cost/4),other:totals(0)},
  byModel:[{harness:'claude',provider:'claude',model:'model-'+key,...totals(cost)}],bySession:[]})
const history={providers:{},windows:[],periods:[period('today','Today',40),period('month','This month',1234)],
  days:Array.from({length:30},(_,i)=>({start:new Date(Date.UTC(2026,10,19+i,5)).toISOString(),claude:i,openai:1,gemini:0,other:0}))}
const claude={limits:[{kind:'weekly_scoped',group:'weekly',model:'Fable',usedPercent:32,resetsAt:new Date(Date.now()+86400000).toISOString(),active:true}],
  windows:[],extraUsage:false,lastGoodAt:new Date().toISOString(),error:null}

test('phone · Usage opens from More with the top model’s remaining allowance, each period by provider, and a period’s detail',async t=>{
  const {open,page}=await setup(t,'webkit',false,'block')
  await page.route('**/api/usage/codex',r=>r.fulfill({json:{windows:[{name:'7d',utilization:1,resetsAt:new Date(Date.now()+86400000).toISOString()}],observedAt:new Date().toISOString(),creditBalance:11764}}))
  await page.route('**/api/usage/claude',r=>r.fulfill({json:claude}))
  await page.route('**/api/usage?*',r=>r.fulfill({json:history}))
  await open('more')
  await page.getByRole('button',{name:'Usage and limits'}).tap()
  const limit=page.locator('[aria-label="Claude allowance"]')
  await limit.getByText('68% left',{exact:true}).waitFor()
  assert.match(await limit.innerText(),/Fable · weekly[\s\S]*Resets .* ET[\s\S]*stops at a limit/i)
  await page.getByText('11,764',{exact:true}).waitFor()
  await page.getByText(/drawing on credits/).waitFor()
  const row=page.getByRole('row').filter({hasText:'This month'})
  assert.deepEqual((await row.getByRole('cell').allInnerTexts()).slice(1),['$617','$309','$309','$1,234'])
  await page.getByText('model-today').waitFor()
  await row.tap()
  await page.getByText('model-month').waitFor()
  assert.equal(await page.getByText('model-today').count(),0)
  assert.equal(await page.locator('.usage').evaluate(e=>e.scrollWidth<=e.clientWidth),true,'Usage scrolls sideways on a phone')
  await page.getByRole('button',{name:'Back to More'}).tap()
  await page.getByRole('heading',{name:'More'}).waitFor()
})

test('phone · the chat menu can start ongoing work, and shows it is on',async t=>{
  const {open,page,a}=await setup(t,'webkit',false,'block')
  const sent=[]
  await page.route('**/api/sessions/*/autopilot',r=>{
    sent.push(r.request().postDataJSON())
    return r.fulfill({json:{enabled:true,generation:1,status:'running',iteration:0,objective:'',reason:null}})
  })
  await open(a.id)
  await page.getByRole('button',{name:'Chat actions'}).tap()
  const menu=page.getByRole('dialog')
  for(const name of ['Keep working','Find in chat','Archive chat']) await menu.getByText(name).waitFor()
  const download=menu.getByRole('link',{name:'Export Markdown'})
  assert.equal(await download.getAttribute('href'),'/api/sessions/'+a.id+'/export')
  assert.equal(await download.getAttribute('rel'),'noopener')
  await menu.getByRole('button',{name:/Keep working/}).tap()
  await page.getByText('This chat will keep working').waitFor()
  assert.equal(sent.length,1)
  assert.equal(sent[0].enabled,true)
  await page.locator('.chat-harness').getByText('Auto on').waitFor()
})
