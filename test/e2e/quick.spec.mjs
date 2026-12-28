import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

const note = 'More messages came in. Please check what’s new and continue where we left off. Leave any email replies for me to send.'
async function arrange(t,engine,desktop=false) {
  const ui = await setup(t,engine,desktop,'block',0,false)
  const {page,a,b,hidden,root} = ui
  const make = (id,title) => ({
    id, title, agent:'codex',cwd:root,updatedAt:new Date().toISOString(),
    hasFrontPage:false,isActive:false,hasTmux:false,autopilot:null,
  })
  const course=make(a.id,'Check DATA 4270 Seminar Messages')
  const grading=make(b.id,'Finalize DATA 4270 grading details')
  const rows=[course,grading,{...make(hidden.id,'DATA 4270 messages'),archived:true}]
  const calls=[]
  await page.route(/\/api\/sessions\?/,r=>{
    const params=new URL(r.request().url()).searchParams
    const id=params.get('id')
    if (params.get('q')==='alpine') return r.fulfill({json:{sessions:[grading]}})
    return r.fulfill({json:{sessions:id ? rows.filter(s=>id===s.id) : rows}})
  })
  await page.route('**/api/sessions/*/send',r=>{
    const req=r.request()
    calls.push({path:new URL(req.url()).pathname,text:req.postDataJSON().text,id:req.headers()['x-feather-message-id']})
    return r.fulfill({json:{ok:true}})
  })
  const sheet = page.getByRole('dialog',{name:desktop?'Quick send':'Ask'})
  const input = sheet.getByRole('textbox',{name:desktop?'Chat and message':'Your request'})
  return {...ui,input,sheet,calls,course,grading}
}

for (const engine of ['webkit','chromium']) {
  test(engine+' · the phone shortcut submits once without waiting for history or starting another chat',async t=>{
    const {open,page,input,sheet,calls,a,b,button}=await arrange(t,engine)
    await page.setViewportSize({width:320,height:590})
    await open(b.id)
    await page.locator('.composer-input:enabled').fill('Keep this draft')
    let unblock
    const gate=new Promise(resolve=>{unblock=resolve})
    await page.route('**/api/sessions/'+a.id+'/messages*',async r=>{ await gate; await r.continue() })
    try {
      await button('Ask').tap()
      assert.equal(await input.evaluate(e=>document.activeElement===e),true)
      await input.fill('4270 messages, go')
      await sheet.getByText('Check DATA 4270 Seminar Messages',{exact:true}).waitFor()
      assert.equal(await sheet.locator('.quick-edit span').textContent(),note)
      assert.deepEqual(calls,[])
      await input.press('Enter')
      await page.locator('.scroll-body').getByText(note,{exact:true}).waitFor()
      await page.locator('.quick-notice').getByText('Submitted to',{exact:false}).waitFor()
      assert.ok(page.url().endsWith('#'+a.id))
      assert.equal(calls.length,1)
      assert.match(calls[0].id,/^quick-[0-9a-f-]{36}$/)
      assert.equal(calls[0].path,'/api/sessions/'+a.id+'/send')
      assert.equal(calls[0].text,note)
      assert.equal(await page.locator('.phone-dock').evaluate(e=>e.clientWidth>=e.scrollWidth),true)
    } finally { unblock() }
    await page.goBack()
    await page.waitForFunction(()=>document.querySelector('.composer-input')?.value==='Keep this draft')
    assert.ok(page.url().endsWith('#'+b.id))
  })

  test(engine+' · launcher link, ambiguous choice, explicit wording and edit stay in this window',async t=>{
    const {open,page,input,sheet,calls,b,button} = await arrange(t,engine)
    await open('quick')
    await input.fill('4270: Check the late responses.')
    await input.press('Enter')
    await sheet.getByText('Which chat?',{exact:true}).waitFor()
    assert.equal(await sheet.locator('.ask-send').count(),2)
    assert.deepEqual(calls,[])
    await button('Send to Finalize DATA 4270 grading details').tap()
    await page.locator('.quick-notice').getByText('Submitted to',{exact:false}).waitFor()
    assert.ok(page.url().endsWith('#'+b.id))
    assert.equal(calls[0].text,'Check the late responses.')
    await button('Ask').tap()
    await input.fill('4270 new messages')
    await button('Edit outgoing message').tap()
    assert.equal(await input.inputValue(),note)
    await input.fill('Only summarize the new messages.')
    await button('Send to Check DATA 4270 Seminar Messages').tap()
    await page.locator('.scroll-body').getByText('Only summarize the new messages.',{exact:true}).waitFor()
    assert.deepEqual(calls.map(c=>c.text),['Check the late responses.','Only summarize the new messages.'])
  })
}

test('Desktop · keyboard shortcut, cancel, no silent fallback to the current chat, search older messages manually',async t=>{
  const {page,open,input,sheet,calls,a,b,button} = await arrange(t,'chromium',true)
  await open(a.id)
  await button('Quick send').waitFor()
  await page.keyboard.press('Control+k')
  await input.fill('42700 messages go')
  await input.press('Enter')
  await sheet.getByText(/No clear title match/).waitFor()
  await page.keyboard.press('Escape')
  await sheet.waitFor({state:'detached'})
  assert.deepEqual(calls,[])
  await button('Quick send').click()
  await input.fill('Alpine: check the latest draft')
  await input.press('Enter')
  await sheet.getByText(/Search messages for/).click()
  await sheet.getByText('Message matches').waitFor()
  await sheet.getByText('Finalize DATA 4270 grading details').click()
  assert.equal(await input.inputValue(),'check the latest draft')
  assert.deepEqual(calls,[])
  await input.press('Enter')
  await page.locator('.quick-notice').getByText('Submitted to',{exact:false}).waitFor()
  assert.equal(calls[0].path,'/api/sessions/'+b.id+'/send')
  assert.ok(page.url().endsWith('#'+b.id))
})

test('Closing, editing or refreshing the directory cannot redirect a pending request',async t=>{
  const {page,open,input,button,calls,course,grading} = await arrange(t,'webkit')
  await open()
  await page.locator('.library-item').first().waitFor()
  async function delayDirectory() {
    let unblock
    const gate=new Promise(resolve=>{unblock=resolve})
    await page.route(/\/api\/sessions\?limit=2000$/,async r=>{
      await gate
      await r.fulfill({json:{sessions:[{...grading,title:course.title}]}})
    },{times:1})
    await button('Ask').tap()
    await input.fill('4270 messages go')
    await page.locator('.quick-edit').waitFor()
    await input.press('Enter')
    return unblock
  }
  let unblock=await delayDirectory()
  unblock()
  await page.getByText(/The matches changed/).waitFor()
  assert.deepEqual(calls,[])
  await button('Close Ask').tap()
  unblock=await delayDirectory()
  await input.fill('4270 grading details')
  unblock()
  await page.locator('.quick-results').getByText('Check DATA 4270 Seminar Messages').first().waitFor()
  await button('Close Ask').tap()
  unblock=await delayDirectory()
  await button('Close Ask').tap()
  unblock()
  await page.waitForTimeout(180)
  assert.deepEqual(calls,[])
})

test('WebKit · the keyboard stays put until Edit and Send receive their taps',async t=>{
  const {page,open,input,button,calls}=await arrange(t,'webkit')
  await page.setViewportSize({width:320,height:568})
  await open('quick')
  await input.fill('4270 messages, go')
  await button('Edit outgoing message').waitFor()
  await page.evaluate(()=>{
    Object.defineProperty(visualViewport,'height',{get:()=>285,configurable:true})
    visualViewport.dispatchEvent(new Event('resize'))
  })
  const rect=await button('Edit outgoing message').boundingBox()
  assert.ok(rect && rect.y+rect.height<=285)
  await button('Edit outgoing message').tap()
  await button('Change destination').waitFor()
  assert.equal(await input.inputValue(),note)
  assert.ok(await input.evaluate(e=>document.activeElement===e))
  await input.fill('Only check the inbox.')
  await button('Send to Check DATA 4270 Seminar Messages').tap()
  await page.locator('.quick-notice').getByText('Submitted to',{exact:false}).waitFor()
  assert.deepEqual(calls.map(c=>c.text),['Only check the inbox.'])
})

test('Voice · review recordings even with a spoken go, cancel an outstanding transcription',async t=>{
  const {page,open,button,input,calls}=await arrange(t,'chromium')
  // Browser capture and encoding with a synthetic stream. No microphone,
  // credentials, external transcription service or live chat in this test.
  await page.addInitScript(()=>{
    Object.defineProperty(window,'SpeechRecognition',{value:undefined})
    Object.defineProperty(window,'webkitSpeechRecognition',{value:undefined})
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      const ctx=new AudioContext()
      const osc=ctx.createOscillator()
      const dest=ctx.createMediaStreamDestination()
      osc.connect(dest)
      osc.start()
      return dest.stream
    }})
  })
  let voice='4270 messages', count=0
  let unblock
  const gate=new Promise(resolve=>{unblock=resolve})
  await page.route('**/api/transcribe',async r=>{
    assert.ok(r.request().postDataBuffer().length>0)
    count++
    if (count===2) await gate
    await r.fulfill({json:{transcript:voice}})
  })
  await open()
  async function record(){
    await button('Ask by voice').tap()
    await page.getByText('Recording · tap stop when done').waitFor()
    await page.waitForTimeout(280)
    await button('Stop dictation').tap()
  }
  await record()
  await button('Edit outgoing message').waitFor()
  assert.equal(await input.inputValue(),voice)
  assert.deepEqual(calls,[])
  await button('Close Ask').tap()
  voice='Four two seven oh. Messages, go!'
  const transcribing=page.waitForRequest('**/api/transcribe')
  await record()
  await transcribing
  await button('Close Ask').tap()
  unblock()
  await page.waitForTimeout(120)
  assert.deepEqual(calls,[])
  await record()
  await button('Edit outgoing message').waitFor()
  assert.deepEqual(calls,[])
  await input.press('Enter')
  await page.locator('.quick-notice').getByText('Submitted to',{exact:false}).waitFor()
  assert.equal(count,3)
  assert.deepEqual(calls.map(c=>c.text),[note])
})


test('Desktop · an early Enter waits for a visible match and a second action',async t=>{
  const {open,page,input,sheet,calls,a,b,button,grading}=await arrange(t,'chromium',true)
  await open(a.id)
  await button('Quick send').waitFor()
  const gate=Promise.withResolvers()
  await page.route(/\/api\/sessions\?limit=2000$/,async r=>{
    await gate.promise
    return r.fulfill({json:{sessions:[{...grading,title:'Juniper field guide'}]}})
  },{times:1})
  await button('Quick send').click()
  try {
    await input.fill('Juniper field guide: Revise the introduction.')
    await input.press('Enter')
  } finally { gate.resolve() }
  await sheet.locator('.quick-edit').or(page.locator('.quick-notice')).first().waitFor()
  assert.deepEqual(calls,[])
  assert.equal(await input.inputValue(),'Juniper field guide: Revise the introduction.')
  await input.press('Enter')
  await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
  assert.equal(calls.length,1)
  assert.equal(calls[0].path,'/api/sessions/'+b.id+'/send')
  assert.equal(calls[0].text,'Revise the introduction.')
})
