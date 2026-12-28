import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

const title='Juniper field guide'
const question=title+': Revise the introduction.'
async function arrange(t,engine) {
  const ui=await setup(t,engine,false,'block',0,engine==='chromium')
  const {page,a,b,hidden,root}=ui
  const row=(id,title)=>({id,title,cwd:root,agent:'codex',updatedAt:new Date().toISOString(),isActive:false,autopilot:null})
  const current=row(a.id,'Trail notes'),dest=row(b.id,title),replacement=row(hidden.id,title)
  const calls=[]
  await page.route('**/api/sessions/*/send',r=>{
    const req=r.request()
    calls.push([new URL(req.url()).pathname.split('/')[3],req.postDataJSON().text])
    return r.fulfill({json:{ok:true}})
  })
  const prompt=page.getByRole('textbox',{name:'Your request'})
  return {...ui,calls,current,dest,replacement,prompt}
}

for (const engine of ['chromium','webkit']) {
  for (const shown of [false,true]) test(engine+(shown?' · Enter cannot redirect to a new chat with the same title':
    ' · Enter before a result cannot send to a chat discovered later'),async t=>{
    const {open,page,touch,a,b,button,calls,current,dest,replacement,prompt}=await arrange(t,engine)
    const release=Promise.withResolvers()
    const rows=[current,...(shown?[dest]:[])]
    await page.route(/\/api\/sessions\?/,async r=>{
      const q=new URL(r.request().url()).searchParams
      if(q.get('limit')==='2000' && !q.has('includeArchived')) {
        await release.promise
        return r.fulfill({json:{sessions:[current,shown?replacement:dest]}})
      }
      return r.fulfill({json:{sessions:q.get('id') ? rows.filter(s=>s.id===q.get('id')) : rows}})
    })
    await open(a.id)
    await page.locator('.composer-input:enabled').waitFor()
    await touch('Ask')
    const action=button('Send to '+title)
    try {
      await prompt.fill(question)
      if(shown) await action.waitFor()
      else await button('Show matching chats').waitFor()
      await prompt.press('Enter')
      if(shown) await button('Checking chat').waitFor()
    } finally {release.resolve()}
    if(shown) await page.getByText('The matches changed.',{exact:false}).waitFor({timeout:3000})
    else await action.or(page.locator('.quick-notice')).first().waitFor({timeout:4000})
    assert.deepEqual(calls,[])
    assert.ok(page.url().endsWith(a.id))
    assert.equal(await prompt.inputValue(),question)
    if(!shown) {
      await prompt.press('Enter')
      await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
      assert.deepEqual(calls,[[b.id,'Revise the introduction.']])
    }
  })

  test(engine+' · voice previews wait for the final words and a separate send',async t=>{
    const {open,page,a,b,button,calls,current,dest,touch,prompt}=await arrange(t,engine)
    await page.addInitScript(()=>{
      window.SpeechRecognition=class {
        start(){ window.mic=this; this.onstart() }
        stop(){ this.onresult({results:[[{transcript:'Juniper field guide: Revise the conclusion.'}]]});this.onend() }
        abort(){this.onend()}
      }
    })
    await page.route(/\/api\/sessions\?/,r=>r.fulfill({json:{sessions:[current,dest]}}))
    await open(a.id)
    await touch('Ask')
    await touch('Dictate request')
    await page.getByText('Listening',{exact:true}).waitFor()
    await page.evaluate(transcript=>window.mic.onresult({results:[[{transcript}]]}),question)
    const send=button('Send to '+title)
    await send.waitFor()
    assert.ok(await send.isDisabled())
    assert.ok(await button('Open '+title+' without sending').isDisabled())
    await prompt.press('Enter')
    assert.equal(await prompt.inputValue(),title+': Revise the conclusion.')
    assert.deepEqual(calls,[])
    await send.tap()
    await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
    assert.deepEqual(calls,[[b.id,'Revise the conclusion.']])
  })
}

test('Retry cannot post to a renamed chat or one that switched to autopilot',async t=>{
  const {open,page,prompt,button,current,dest,calls}=await arrange(t,'chromium')
  let match=dest
  await page.route(/\/api\/sessions\?/,r=>r.fulfill({json:{sessions:[current,match]}}))
  const sent=[]
  await page.route('**/api/sessions/*/send',r=>{
    sent.push([r.request().headers()['x-feather-message-id'],r.request().postDataJSON().text])
    if(sent.length===1) return r.fulfill({json:{ok:false}})
    return r.fallback()
  })
  await open('ask')
  await prompt.fill(question)
  const send=button('Send to '+title)
  await send.tap()
  const notice=page.locator('.quick-notice.failed')
  await notice.waitFor()
  for(const changed of [{...dest,title:'Different project'},{...dest,autopilot:{enabled:true}}]) {
    match=changed
    await Promise.all([page.waitForResponse('**/api/sessions?limit=2000'),button('Retry').tap()])
    await notice.getByText('Open the chat to check this message.').waitFor()
    assert.equal(sent.length,1)
  }
  match=dest
  await button('Retry').tap()
  await page.locator('.quick-notice').getByText(/Submitted to/).waitFor()
  assert.deepEqual(sent,[sent[0],sent[0]])
  assert.deepEqual(calls,[[dest.id,'Revise the introduction.']])
})
