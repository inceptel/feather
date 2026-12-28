import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'
import { readNote } from '../../frontend/src/replies/format.ts'

const body='I’ll work in the background while we talk.'
for (const [engine,desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  test(engine+(desktop?' desktop':' phone')+' · quiet likes and quoted replies survive switching chats, retries and reopening',async t=>{
    const {open,page,button,a,b,root}=await setup(t,engine,desktop,'block')
    fs.appendFileSync(path.join(root,'.codex','sessions','rollout-'+a.externalId+'.jsonl'),
      JSON.stringify({type:'response_item',timestamp:new Date().toISOString(),payload:{
        type:'message',role:'assistant',id:'update-1',phase:'commentary',content:[{type:'output_text',text:body}]}})+'\n')
    const sent=[]
    await page.route('**/api/sessions/*/send',async r=>{
      const req=r.request()
      assert.equal(new URL(req.url()).pathname,'/api/sessions/'+a.id+'/send')
      const text=req.postDataJSON().text
      sent.push({key:req.headers()['x-feather-message-id'],text})
      if(sent.length===1)return r.fulfill({status:503,json:{error:'No connection'}})
      await r.fulfill({json:{ok:true}})
      a.say(text,'user')
    })
    await open(a.id)
    const update=page.locator('.msg-assistant[data-message-id="update-1"]')
    const like=update.locator('.msg-like')
    const reply=update.locator('.msg-reply')
    const draft=page.locator('.reply-draft')
    const input=page.locator('.composer-input')
    await update.waitFor()
    if(!desktop){
      const rect=await like.boundingBox(),next=await reply.boundingBox()
      assert.ok(rect.width>=44 && rect.height>=44 && next.x>=rect.x+rect.width-0.1)
    }
    await like.click()
    assert.equal(await like.getAttribute('aria-pressed'),'true')
    await like.click()
    assert.equal(await like.getAttribute('aria-pressed'),'false')
    await like.click()
    await input.fill('Yes, exactly!')
    await reply.click()
    assert.equal(await input.inputValue(),'Yes, exactly!')
    assert.ok(await input.evaluate(el=>document.activeElement===el))
    await draft.getByText(body,{exact:true}).waitFor()
    await button('Cancel reply').click()
    assert.equal(await draft.count(),0)
    await reply.click()
    assert.deepEqual(sent,[])
    await open(b.id)
    await page.getByText('Rendezvous in the mountains').waitFor()
    assert.equal(await draft.count(),0)
    assert.equal(await input.inputValue(),'')
    assert.equal(await page.locator('.msg-like[aria-pressed=true]').count(),0)
    await open(a.id)
    await draft.getByText(body,{exact:true}).waitFor()
    assert.equal(await like.getAttribute('aria-pressed'),'true')
    await button('Send').click()
    await page.getByText(/No connection/).first().waitFor()
    await draft.waitFor()
    await button('Send').click()
    await draft.waitFor({state:'hidden'})
    assert.equal(sent.length,2)
    assert.deepEqual(sent[0],sent[1])
    const q={id:'update-1',text:body}
    assert.deepEqual(readNote(sent[0].text),{text:'Yes, exactly!',note:{replyTo:q,thumbsUp:[q]}})
    await page.reload({waitUntil:'domcontentloaded'})
    const answered=page.locator('.msg-user').filter({hasText:'Yes, exactly!'})
    const quoted=answered.locator(':scope > .reply-preview')
    await quoted.waitFor()
    assert.ok(!(await answered.innerText()).includes('Feather chat context'))
    await quoted.click()
    await page.locator('.msg-jump-hl[data-message-id="update-1"]').waitFor()
    assert.equal(await draft.count(),0)
    assert.equal(await input.inputValue(),'')
    await input.fill('Another message')
    await input.press('Enter')
    await page.getByText('Another message',{exact:true}).first().waitFor()
    await page.waitForFunction(()=>document.querySelector('.composer-input').value==='')
    assert.equal(sent[2].text,'Another message')
    assert.equal(await page.locator('.msg-user .msg-reply').count(),0)
  })
}

test('A thumbs up canceled before sending leaves nothing in the next message',async t=>{
  const {page,open,a}=await setup(t,'webkit',false,'block')
  let posted
  await page.route('**/api/sessions/*/send',r=>{
    posted=r.request().postDataJSON().text
    return r.fulfill({json:{ok:true}})
  })
  await open(a.id)
  const first=page.locator('.msg-like').first()
  await first.tap()
  await first.tap()
  assert.equal(posted,undefined)
  await page.locator('.composer-input').fill('Just this')
  await page.getByRole('button',{name:'Send',exact:true}).tap()
  await page.waitForFunction(()=>!document.querySelector('.composer-input').value)
  assert.equal(posted,'Just this')
})
