import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './mobileFixture.mjs'
import {preference,readNote} from '../../frontend/src/replies/format.ts'

const ask='Where is the Half Day video?'
const message='Please look for the file and verify the edit.'

async function arrange(t,engine,desktop=false,personal=true) {
  const ui=await setup(t,engine,desktop,'block',0,personal)
  const {a,b,page,root}=ui
  const prefs=[],sent=[]
  const rows=[a,b].map((s,i)=>({
    id:s.id,title:i?'Other project':'Microcomedies and Half Day',cwd:root,agent:'codex',
    updatedAt:new Date().toISOString(),isActive:true,hasTmux:true,hasFrontPage:false,autopilot:null
  }))
  a.say('I can check the clip for you.')
  await page.route('**/api/prefs',r=>{
    prefs.push(r.request().method())
    return r.fulfill({json:{content:'Prior preference.\n'+preference+'\nOther preference.'}})
  })
  await page.route(/\/api\/sessions\?/,r=>{
    const params=new URL(r.request().url()).searchParams
    const id=params.get('id')
    return r.fulfill({json:{sessions:params.get('q')?[]:id?rows.filter(s=>s.id===id):rows}})
  })
  await page.route('**/api/sessions/*/send',r=>{
    const req=r.request()
    const id=new URL(req.url()).pathname.split('/')[3]
    const text=req.postDataJSON().text
    sent.push({id,text,key:req.headers()['x-feather-message-id']})
    if(id===a.id) a.say(text,'user')
    return r.fulfill({json:{ok:true}})
  })
  return {...ui,rows,prefs,sent}
}

for(const [engine,desktop] of [['webkit',false],['chromium',true]]){
  test(engine+' gives running direct conversations the preference once, keeping the visible question separate',async t=>{
    const {open,page,button,a,prefs,sent}=await arrange(t,engine,desktop)
    await open(a.id)
    const input=page.locator('.composer-input')
    const bubble=page.locator('.msg-assistant').last()
    await bubble.locator('.msg-reply').click()
    await input.fill(message)
    assert.equal(sent.length,0)
    await button('Send').click()
    await page.locator('.chat-preference').first().waitFor()
    await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    assert.equal(sent.length,1)
    assert.ok(sent[0].text.includes(preference))
    const {text,note}=readNote(sent[0].text)
    assert.equal(text,message)
    assert.ok(note.liaison && note.replyTo.text==='I can check the clip for you.')
    const details=page.locator('.msg-user .chat-preference').first()
    await details.locator('summary').click()
    assert.equal(await details.locator('p').innerText(),preference)
    await page.reload({waitUntil:'domcontentloaded'})
    await page.locator('.chat-preference').first().waitFor()
    await input.fill('Any update?')
    await button('Send').click()
    await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    assert.equal(sent[1].text,'Any update?')
    assert.deepEqual(prefs,['GET','GET'])
  })
}
for(const what of ['autopilot','other-site','automation','resuming']){
  test(what+' receives just the question',async t=>{
    const {open,a,page,rows,prefs,sent}=await arrange(t,'chromium',false,what!=='other-site')
    if(what==='automation')rows[0].automated=true
    if(what==='autopilot')rows[0].autopilot={enabled:true}
    if(what==='resuming')rows[0].isActive=rows[0].hasTmux=false
    await open(a.id)
    await page.getByText('I can check the clip for you.',{exact:true}).first().waitFor()
    const input=page.locator('.composer-input')
    await input.fill(message)
    await input.press('Enter')
    await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    assert.equal(sent.length,1)
    assert.equal(sent[0].text,message)
    if(what==='other-site')assert.deepEqual(prefs,[])
  })
}
test('Ask uses the same direct chat preference and a single delivery, including from the home screen',async t=>{
  const {open,a,page,sent,touch,button}=await arrange(t,'webkit')
  await open()
  await touch('Ask')
  const box=page.getByRole('textbox',{name:'Your request'})
  await box.fill(ask)
  await button('Send to Microcomedies and Half Day').waitFor()
  assert.equal(sent.length,0)
  await box.press('Enter')
  await page.locator('.chat-preference').first().waitFor()
  assert.equal(sent.length,1)
  assert.equal(sent[0].id,a.id)
  assert.deepEqual(readNote(sent[0].text),{text:ask,note:{liaison:true}})
})
