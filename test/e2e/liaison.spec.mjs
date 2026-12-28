import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from './mobileFixture.mjs'
import {openChatSettings} from './conversationFixture.mjs'
import {helperPreferenceText,preference,readNote} from '../../frontend/src/replies/format.ts'

const message='Please look for the file and verify the edit.'

async function arrange(t,engine,desktop=false) {
  const ui=await setup(t,engine,desktop,'block')
  const {a,b,page,root}=ui
  const prefs=[],sent=[]
  const rows=[a,b].map((s,i)=>({
    id:s.id,title:i?'Other project':'Trail video',cwd:root,agent:'codex',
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
  test(engine+' keeps a browser-wide helper setting across reloads, separate from the visible question',async t=>{
    const {open,page,button,a,prefs,sent}=await arrange(t,engine,desktop)
    await open(a.id)
    const input=page.locator('.composer-input')
    const bubble=page.locator('.msg-assistant').last()
    await bubble.waitFor()
    const close = await openChatSettings(page,desktop)
    const jobs=page.getByRole('switch',{name:/Longer jobs/})
    assert.equal(await jobs.isChecked(),false)
    await jobs.check()
    await close()
    await bubble.locator('.msg-reply').click()
    await input.fill(message)
    assert.equal(sent.length,0)
    await button('Send').click()
    await page.locator('.chat-preference').first().waitFor()
    await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    assert.equal(sent.length,1)
    assert.ok(sent[0].text.endsWith(helperPreferenceText))
    const {text,note}=readNote(sent[0].text)
    assert.equal(text,message)
    assert.ok(note.liaison==='helper' && note.replyTo.text==='I can check the clip for you.')
    const details=page.locator('.msg-user .chat-preference').first()
    await details.locator('summary').click()
    assert.equal(await details.locator('p').innerText(),helperPreferenceText)
    await page.reload({waitUntil:'domcontentloaded'})
    await page.locator('.chat-preference').first().waitFor()
    await input.fill('Any update?')
    await button('Send').click()
    await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    assert.equal(sent.length,2)
    assert.deepEqual(readNote(sent[1].text),{text:'Any update?',note:{liaison:'helper'}})
    assert.deepEqual(prefs,[])
  })
}
test('Old choices carry over within a mount and turning a switch off wins on reload',async t=>{
  const {open,a,b,page}=await arrange(t,'webkit')
  await page.addInitScript(id=>{
    for(const feature of ['sidecars','typing']) localStorage.setItem('feather.helpers.1..'+feature+'.'+id,'on')
  },b.id)
  await page.route('**/api/health',r=>r.fulfill({json:{capabilities:{typing:true}}}))
  await open(a.id)
  await openChatSettings(page)
  const switches = page.getByRole('switch')
  assert.equal(await switches.count(),2)
  for(const s of await switches.all()) {
    assert.equal(await s.isChecked(),true)
    await s.uncheck()
  }
  await page.reload({waitUntil:'domcontentloaded'})
  await switches.last().waitFor()
  assert.equal(await switches.count(),2)
  for(const s of await switches.all()) assert.equal(await s.isChecked(),false)
})

test('Unrelated mounts stay separate and unavailable settings do not enable delegation',async t=>{
  const {open,a,b,page,sent}=await arrange(t,'chromium')
  await page.addInitScript(id=>{
    localStorage.setItem('feather.helpers.1./other.sidecars.'+id,'on')
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function(k,v) {
      if(k.includes('helpers.2.') && v==='on') throw new DOMException('Storage full','QuotaExceededError')
      return save.call(this,k,v)
    }
  },b.id)
  await open(a.id)
  const close=await openChatSettings(page)
  const jobs=page.getByRole('switch',{name:/Longer jobs/})
  assert.equal(await jobs.isChecked(),false)
  await jobs.click()
  await page.getByText('Couldn’t save changes in this browser.').waitFor()
  assert.equal(await jobs.isDisabled(),true)
  assert.equal(await jobs.isChecked(),false)
  await close()
  const input=page.locator('.composer-input')
  await input.fill(message)
  await input.press('Enter')
  await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
  assert.equal(sent[0].text,message)
})

for(const what of ['autopilot','default','automation','worker','resuming']){
  test(what+' receives just the question',async t=>{
    const {open,a,page,rows,prefs,sent}=await arrange(t,'chromium')
    if(['autopilot','automation','worker'].includes(what)) {
      await page.addInitScript(()=>{
        for(const feature of ['sidecars','typing']) localStorage.setItem('feather.helpers.2..'+feature,'on')
      })
      await page.route('**/api/health',r=>r.fulfill({json:{capabilities:{typing:true}}}))
    }
    if(what==='worker')rows[0].isSidecarPeer=true
    if(what==='automation')rows[0].automated=true
    if(what==='autopilot')rows[0].autopilot={enabled:true}
    if(what==='resuming')rows[0].isActive=rows[0].hasTmux=false
    await open(a.id)
    await page.getByText('I can check the clip for you.',{exact:true}).first().waitFor()
    const input=page.locator('.composer-input')
    await input.focus()
    await page.keyboard.insertText(message+' ')
    await page.waitForTimeout(600)
    await input.press('Enter')
    await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
    assert.equal(sent.length,1)
    assert.equal(sent[0].text,message)
    assert.deepEqual(prefs,[])
  })
}
test('A direct question from the chat list reaches the selected conversation once',async t=>{
  const {open,a,page,sent,touch}=await arrange(t,'webkit')
  await open()
  assert.equal(await page.getByRole('button',{name:'Ask',exact:true}).count(),0)
  await page.getByText('Trail video',{exact:true}).tap()
  await page.locator('.composer-input:enabled').fill('Where is the video?')
  assert.equal(sent.length,0)
  await touch('Send')
  await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
  assert.equal(sent.length,1)
  assert.equal(sent[0].id,a.id)
  assert.equal(sent[0].text,'Where is the video?')
})
