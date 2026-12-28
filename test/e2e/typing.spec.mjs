import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

const before='There are many mistkaes '
const after='There are many mistakes '
const correction={edits:[['mistkaes','mistakes']]}
const changed='I typed that myself '
const field='.composer-input'

async function compose(t,engine,desktop=false,personal=true) {
  const ui=await setup(t,engine,desktop,'block',0,personal)
  const {a,page,button,open}=ui
  a.say('We are preparing the short film.')
  a.say('The title is Half Day.')
  a.say('Here is the alternate scene.')
  a.say('The story takes place on Wednesday.')
  a.say('Is this the version you liked?')
  const requests=[],checks=[]
  let count=0
  await page.route('**/feather-typing/available',route=>{
    count++
    return route.fulfill({json:{enabled:true}})
  })
  await page.route('**/feather-typing/check',async route=>{
    requests.push(route.request().postDataJSON())
    let release
    const wait=new Promise(resolve=>{release=resolve})
    checks.push((json=correction,status=200)=>release({json,status}))
    const response=await wait
    await route.fulfill(response).catch(e=>{ if(!/closed|cancelled|aborted|intercept|handled/i.test(e.message))throw e })
  })
  t.after(()=>checks.forEach(release=>release({edits:[]})))
  await open(a.id)
  const input=page.locator(field)
  const off=button('Turn off AI autocorrect'),on=button('Turn on AI autocorrect')
  if(personal) await off.waitFor()
  await page.getByText('Is this the version you liked?',{exact:true}).first().waitFor()
  async function check(n=0) {
    for(let i=0;i<100 && !checks[n];i++) await page.waitForTimeout(35)
    assert.ok(checks[n],'expected a check')
    return checks[n]
  }
  return {...ui,input,off,on,requests,check,available:()=>count}
}

for(const [engine,desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  test(engine+(desktop?' desktop':' phone')+' checks the selected chat as you keep typing. Undo leaves new words alone',async t=>{
    const {page,a,button,input,requests,check}=await compose(t,engine,desktop)
    const reply=page.locator('.msg-assistant').filter({hasText:'Is this the version you liked?'}).last()
    await reply.locator('.msg-reply').click()
    await input.fill(before+'wh')
    const release=await check()
    assert.deepEqual(requests[0],{draft:before.trim(),topic:'Story plan for autumn',reply:'Is this the version you liked?',
      recent:['The title is Half Day.','Here is the alternate scene.','The story takes place on Wednesday.']})
    await input.pressSequentially('ile I am ty')
    release()
    const undo=button('Undo AI correction')
    await undo.waitFor()
    const expected=after+'while I am ty'
    assert.equal(await input.inputValue(),expected)
    assert.deepEqual(await input.evaluate((el,id)=>[document.activeElement===el,el.selectionStart,el.selectionEnd,
      localStorage.getItem('feather3-draft-'+id)],a.id),[true,expected.length,expected.length,expected])
    await input.pressSequentially('ping')
    await undo.click()
    assert.equal(await input.inputValue(),before+'while I am typing')
    assert.equal(await undo.count(),0)
    await input.pressSequentially(' more words ')
    const later=await check(1)
    later()
    await page.waitForTimeout(160)
    assert.equal(await input.inputValue(),before+'while I am typing more words ')
  })
}

for(const action of ['manual','switch','selection','off','send','quote']) {
  test('A result arriving after '+action+' cannot overwrite a draft or delay sending',async t=>{
    const {page,button,open,a,b,input,off,on,check}=await compose(t,'webkit')
    const seen=[]
    await page.route('**/api/sessions/*/send',r=>{
      seen.push(r.request().postDataJSON().text)
      return r.fulfill({json:{ok:true}})
    })
    await input.fill(before)
    const release=await check()
    if(action==='manual') await input.fill(changed)
    if(action==='switch'){
      await open(b.id)
      await page.getByText('Rendezvous in the mountains').waitFor()
      await input.fill(changed)
    }
    if(action==='selection') await input.evaluate(el=>el.setSelectionRange(2,7))
    if(action==='off') {await off.tap(); await on.waitFor()}
    if(action==='quote') await page.locator('.msg-reply').last().click()
    if(action==='send'){
      await button('Send').tap()
      await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
      assert.deepEqual(seen,[before.trim()])
      await input.fill(changed)
    }
    release()
    await page.waitForTimeout(200)
    assert.equal(await input.inputValue(),['manual','switch','send'].includes(action)?changed:before)
    assert.equal(await page.locator('.typing-notice').count(),0)
    if(action==='switch'){
      await open(a.id)
      await page.getByText('Is this the version you liked?',{exact:true}).first().waitFor()
      assert.equal(await input.inputValue(),before)
    }
    if(action==='selection') assert.deepEqual(await input.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,7])
    if(action==='off'){
      await page.reload({waitUntil:'domcontentloaded'})
      await on.waitFor()
      assert.equal(await off.count(),0)
    }
  })
}
for (const personal of [true,false]){
  test(personal?'No typing requests from code, sensitive prose, pasted text, IME or while off':'Other installation never probes or uses the personal corrector',async t=>{
    const {page,input,off,on,requests,available}=await compose(t,'chromium',false,personal)
    await input.fill(personal?'Please use a password here ':before)
    await page.waitForTimeout(200)
    if(personal){
      await input.fill('git commit test message ')
      await page.waitForTimeout(200)
      await input.fill('')
      await input.evaluate((el,s)=>{
        el.value=s
        el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste'}))
      },before)
      await input.pressSequentially('yes ')
      await page.waitForTimeout(200)
      await input.fill('')
      await input.dispatchEvent('compositionstart')
      await input.fill(before)
      await page.waitForTimeout(200)
      await input.dispatchEvent('compositionend')
      await off.tap()
      await on.waitFor()
      await input.fill(before+'I type very rapidly ')
      await page.waitForTimeout(200)
    }else{
      assert.equal(available(),0)
      assert.equal(await off.count(),0)
    }
    assert.deepEqual(requests,[])
  })
}

test('A slow or unavailable service leaves the composer usable',async t=>{
  const {page,input,check}=await compose(t,'chromium')
  await input.fill(before)
  const release=await check()
  release({},429)
  await page.locator('.typing-paused').waitFor()
  await input.pressSequentially('and I keep typing')
  assert.equal(await input.inputValue(),before+'and I keep typing')
})
