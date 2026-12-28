import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

const question='Where is the Half Day Wednesday video with the nose boop so I can download it?'
const title='Microcomedies and Half Day'
const delay=()=>{
  let done
  const wait=new Promise(resolve=>{done=resolve})
  return {wait,done}
}

async function arrange(t,engine,earlier=true) {
  const ui=await setup(t,engine,false,'block',0,earlier)
  const {a,b,page,hidden,root}=ui
  function item(id,name) {
    return {id,title:name,cwd:root,agent:'codex',updatedAt:new Date().toISOString(),isActive:false,hasFrontPage:false,autopilot:null}
  }
  const series=item(a.id,title)
  const other=item(b.id,'Bird calls and rivers')
  const rows=[other,series,{...item(hidden.id,'Half Day'),archived:true}]
  const calls=[],queries=[],preloads=[],friend=[]
  page.on('request',req=>{
    const url=new URL(req.url())
    if (url.pathname.startsWith('/friend/')) friend.push(url.pathname)
    if (url.pathname.endsWith('/messages') && url.searchParams.get('limit')==='16')
      preloads.push(url.pathname.split('/')[3])
  })
  t.after(()=>assert.deepEqual(friend,[]))
  await page.route(/\/api\/sessions\?/,r=>{
    const q=new URL(r.request().url()).searchParams
    const topic=q.get('q')
    if (topic) queries.push(topic)
    const result=['the-gallery','gallery'].includes(topic) ? [{...series,match:{count:5,snippet:[]}}] :
      topic ? [] : q.get('id') ? rows.filter(s=>s.id===q.get('id')) : rows
    return r.fulfill({json:{sessions:result}})
  })
  await page.route('**/api/sessions/*/send',r=>{
    const req=r.request()
    calls.push({id:new URL(req.url()).pathname.split('/')[3],text:req.postDataJSON().text,key:req.headers()['x-feather-message-id']})
    return r.fulfill({json:{ok:true}})
  })
  const sheet=page.getByRole('dialog',{name:'Ask',exact:true})
  const input=sheet.getByRole('textbox',{name:'Your request'})
  return {...ui,input,sheet,calls,queries,preloads,series,other,rows}
}

for (const [engine,earlier] of [['chromium',true],['webkit',true],['chromium',false],['webkit',false]]) {
  test(engine+(earlier?' · Today':' · standalone')+' · Ask preloads the right chat and sends once while full history is stalled',async t=>{
    const {open,page,a,b,input,sheet,button,touch,calls,preloads}=await arrange(t,engine,earlier)
    await open(b.id)
    await page.locator('.composer-input:enabled').fill('Return to this draft')
    a.say('Previously discussed in the series')
    const gate=delay(),loaded=delay()
    await page.route('**/api/sessions/'+a.id+'/messages*',async r=>{
      if (new URL(r.request().url()).searchParams.get('limit')==='16') {
        const res=await r.fetch()
        await r.fulfill({response:res})
        loaded.done()
      } else {
        await gate.wait
        await r.continue()
      }
    })
    try {
      await touch('Ask')
      assert.equal(await input.evaluate(el=>document.activeElement===el),true)
      await input.fill('Where is the Half Day')
      await sheet.getByText(title,{exact:true}).waitFor()
      await Promise.race([loaded.wait,page.waitForTimeout(3000)])
      assert.deepEqual(preloads,[a.id])
      await input.fill(question)
      await page.waitForTimeout(240)
      assert.deepEqual(preloads,[a.id])
      assert.deepEqual(calls,[])
      assert.ok(page.url().endsWith('#'+b.id))
      assert.equal(await page.evaluate(()=>localStorage.getItem('feather3-chat-cache-v1')?.includes('Previously discussed')||false),false)
      await button('Send to '+title).waitFor()
      await input.press('Enter')
      await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
      const thread=page.locator('.scroll-body')
      await thread.getByText(question,{exact:true}).waitFor()
      await thread.getByText('Previously discussed in the series').waitFor({timeout:2600})
      assert.equal(calls.length,1)
      assert.match(calls[0].key,/^quick-[0-9a-f-]{36}$/)
      assert.equal(calls[0].text,question)
      assert.equal(calls[0].id,a.id)
      assert.ok(page.url().endsWith('#'+a.id))
    } finally { gate.done() }
    await page.goBack()
    await page.waitForFunction(()=>document.querySelector('.composer-input')?.value==='Return to this draft')
  })
}

for(const engine of ['chromium','webkit']) {
  test(engine+' · voice searches interim speech, replaces corrections and only delivers on Enter',async t=>{
    const {page,open,touch,input,sheet,calls,preloads,a,b}=await arrange(t,engine)
    await page.addInitScript(()=>{
      window.starts=0
      window.SpeechRecognition=class {
        start(){
          window.mic=this
          window.starts++
          this.onstart()
        }
        stop(){this.onend()}
        abort(){this.onend()}
        speech(text,final=false){this.onresult({results:[Object.assign([{transcript:text}],{isFinal:final})]})}
      }
    })
    await open()
    await touch('Ask by voice')
    await sheet.getByText('Listening',{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>window.mic.interimResults),true)
    await page.evaluate(()=>window.mic.speech('Where are the bird calls'))
    await sheet.getByText('Bird calls and rivers',{exact:true}).waitFor()
    await page.waitForTimeout(320)
    assert.deepEqual(preloads,[b.id])
    await page.evaluate(()=>window.mic.speech('Where is the half day video'))
    await sheet.getByText(title,{exact:true}).waitFor()
    await page.waitForTimeout(320)
    assert.deepEqual(preloads,[b.id,a.id])
    await page.evaluate(text=>window.mic.speech(text,true),question+' Go.')
    await touch('Stop dictation')
    assert.equal(await input.inputValue(),question+' Go.')
    assert.deepEqual(calls,[])
    await input.fill(question)
    await page.evaluate(()=>window.mic.speech('a late recognition event'))
    assert.equal(await input.inputValue(),question)
    await input.press('Enter')
    await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
    assert.deepEqual(calls.map(x=>[x.id,x.text]),[[a.id,question]])
  })

  test(engine+' · opening by name and using transcript evidence never silently post',async t=>{
    const {page,open,a,input,sheet,calls,queries,touch,button}=await arrange(t,engine)
    await open('friend')
    await input.fill('Where is The Gallery?')
    await sheet.getByText(title,{exact:true}).waitFor()
    assert.deepEqual(queries,['the-gallery'])
    await input.press('Enter')
    assert.deepEqual(calls,[])
    await touch('Open '+title+' without sending')
    await page.locator('.composer-input:enabled').waitFor()
    assert.ok(page.url().endsWith('#'+a.id))
    await open('quick')
    await input.fill('Take me to the half day chat')
    await button('Open '+title).waitFor()
    await input.press('Enter')
    await page.locator('.composer-input:enabled').waitFor()
    assert.ok(page.url().endsWith('#'+a.id))
    assert.deepEqual(calls,[])
    await touch('Ask')
    await input.fill('Where is the Gallery?')
    await touch('Send to '+title)
    await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
    assert.deepEqual(calls.map(x=>[x.id,x.text]),[[a.id,'Where is the Gallery?']])
  })
}

test('A stalled microphone cannot block typing or deliver a late result',async t=>{
  const {open,page,touch,input,button,calls}=await arrange(t,'webkit')
  await page.addInitScript(()=>{
    window.starts=0
    window.SpeechRecognition=class {
      start(){ window.mic=this; window.starts++ }
      abort(){ window.stopped=true }
    }
  })
  await open('ask')
  await input.waitFor()
  assert.equal(await page.evaluate(()=>window.starts),0)
  await touch('Dictate request')
  await page.getByText('Opening microphone',{exact:true}).waitFor()
  await input.fill(question)
  assert.equal(await page.evaluate(()=>window.stopped),true)
  await page.evaluate(()=>window.mic.onresult({results:[[{transcript:'Open Bird Calls'}]]}))
  await button('Send to '+title).waitFor()
  assert.equal(await input.inputValue(),question)
  await input.press('Shift+Enter')
  assert.deepEqual(calls,[])
  await touch('Close Ask')
  await touch('More')
  assert.equal(await page.getByRole('link',{name:'Voice call with Friend'}).getAttribute('href'),'/friend/')
})

test('An old search cannot replace a later destination or trigger a send',async t=>{
  const {open,input,page,sheet,series,calls}=await arrange(t,'webkit')
  const gate=delay(),began=delay()
  await page.route(/\/api\/sessions\?.*q=landscape/,async route=>{
    began.done()
    await gate.wait
    await route.fulfill({json:{sessions:[{...series,match:{count:11,snippet:[]}}]}})
  })
  await open('ask')
  try {
    await input.fill('Which landscape?')
    await Promise.race([began.wait,page.waitForTimeout(3000).then(()=>{throw Error('Search never ran')})])
    await input.fill('Open bird calls')
    await sheet.getByText('Bird calls and rivers',{exact:true}).waitFor()
  } finally { gate.done() }
  await page.waitForTimeout(400)
  assert.equal(await sheet.getByText(title,{exact:true}).count(),0)
  assert.deepEqual(calls,[])
})

test('No send offline or on reload, and Retry reuses the original receipt',async t=>{
  const {open,input,page,sheet,touch,calls,a}=await arrange(t,'chromium')
  const receipts=[]
  await page.route('**/api/sessions/*/send',async r=>{
    receipts.push(r.request().headers()['x-feather-message-id'])
    if(receipts.length===1) return r.fulfill({status:503,json:{error:'No response'}})
    return r.fallback()
  })
  await open('ask')
  await input.fill(question)
  await sheet.getByText(title,{exact:true}).waitFor()
  await page.context().setOffline(true)
  await input.press('Enter')
  await sheet.getByText(/offline/).waitFor()
  assert.equal(await input.inputValue(),question)
  assert.deepEqual(receipts,[])
  await page.context().setOffline(false)
  await input.press('Enter')
  await page.locator('.quick-notice.failed').waitFor()
  await page.reload({waitUntil:'domcontentloaded'})
  await page.locator('.quick-notice.failed').waitFor()
  assert.equal(receipts.length,1)
  await touch('Retry')
  await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
  assert.deepEqual(receipts,[receipts[0],receipts[0]])
  assert.deepEqual(calls,[{id:a.id,text:question,key:receipts[0]}])
})
