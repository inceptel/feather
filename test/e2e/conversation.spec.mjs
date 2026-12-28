import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './conversationFixture.mjs'
import { readNote } from '../../frontend/src/replies/format.ts'

for (const engine of ['webkit','chromium']) {
  test(engine + ' · one opt-in spelling check handles phone slips and can be undone', async t => {
    const { page, open, a, button, compose, helpers } = await setup(t, engine)
    a.say('We can test the map.')
    await page.route('**/api/health', route => route.fulfill({ json:{capabilities:{typing:true}} }))
    await page.route('**/api/typing/check', route => route.fulfill({
      json:{edits:[['is. Joy', 'is not'], ['send', 'spend'], ['wevcan', 'we can']]},
    }))
    await open(a.id)
    const close = await helpers()
    await page.getByRole('switch', {name:/Live AI/}).check()
    await close()
    await compose.tap()
    const typed = 'It is. Joy always easy. I think wevcan send it. '
    await page.keyboard.insertText(typed)
    await button('Undo AI correction').waitFor()
    assert.equal(await compose.inputValue(), 'It is not always easy. I think we can send it. ')
    await button('Undo AI correction').tap()
    assert.equal(await compose.inputValue(), typed)
  })

  test(engine + ' · thumbs up, reply, retry after a lost receipt and sidecars across chats', async t => {
    const { page,a,b,open,button,compose,helpers } = await setup(t,engine)
    const sent=[]
    const answer='The yellow trail has a bridge across the creek.'
    a.say(answer)
    await page.route('**/api/sessions/*/send',route=>{
      const req=route.request()
      sent.push({body:req.postDataJSON().text,id:req.headers()['x-feather-message-id']})
      return route.fulfill({ json:{ ok:sent.length>1 } })
    })
    await open(a.id)
    await button('Thumbs up').tap()
    await button('Reply').tap()
    await compose.fill('That’s the one.')
    assert.equal(await page.locator('.reply-draft span').textContent(),answer)
    assert.equal(sent.length,0)
    await page.reload({waitUntil:'domcontentloaded'})
    await button('Remove thumbs up').waitFor()
    await button('Cancel reply').waitFor()
    assert.equal(await compose.inputValue(),'That’s the one.')
    await button('Send').tap()
    await page.getByText('Send not confirmed.',{exact:false}).waitFor()
    assert.equal(await compose.inputValue(),'That’s the one.')
    await button('Send').tap()
    await page.locator('.msg-user .reply-preview').first().waitFor()
    assert.equal(sent.length,2)
    assert.ok(sent[0].id)
    assert.deepEqual(sent[0],sent[1])
    const {text,note}=readNote(sent[0].body)
    assert.equal(text,'That’s the one.')
    assert.equal(note.replyTo.text,answer)
    assert.equal(note.thumbsUp[0].text,answer)
    assert.ok(!note.liaison)
    await button('Cancel reply').waitFor({state:'detached'})
    assert.equal(await compose.inputValue(),'')
    await page.locator('.reply-preview').first().tap()
    const close = await helpers()
    const jobs=page.getByRole('switch',{name:/Longer jobs/})
    assert.equal(await jobs.isChecked(),false)
    await jobs.check()
    await close()
    await compose.fill('Please prepare the walking map.')
    await button('Send').tap()
    await page.locator('details.chat-preference').waitFor()
    assert.deepEqual(readNote(sent[2].body).note,{liaison:'helper'})
    assert.match(sent[2].body,/Delegate only authorized work\./)
    const shown=await page.locator('details.chat-preference p').first().textContent()
    assert.ok(shown && sent[2].body.endsWith(shown))
    await open(b.id)
    await page.locator('.chat-info strong, .topbar-title strong',{hasText:'Juniper'}).waitFor()
    await button('Thumbs up').waitFor()
    await compose.fill('A short question')
    await button('Send').tap()
    await page.getByText('A short question',{exact:true}).waitFor()
    assert.deepEqual(readNote(sent[3].body),{text:'A short question',note:{liaison:'helper'}})
  })

  test(engine + ' · correction during fast input preserves the suffix, caret, attachment, draft and Undo', async t=>{
    const {page,a,open,button,compose,helpers}=await setup(t,engine)
    a.say('We can walk from the bridge to the falls.')
    const requests=[]
    const held=[]
    await page.route('**/api/health',r=>r.fulfill({json:{capabilities:{typing:true}}}))
    await page.route('**/api/typing/check',r=>{
      requests.push(r.request().postDataJSON())
      held.push(edits=>r.fulfill({json:{edits}}))
    })
    const waitFor=async n=>{
      for(let i=0;i<100 && held.length<n;i++) await page.waitForTimeout(50)
      assert.equal(held.length,n)
    }
    await open(a.id)
    await button('Reply').waitFor()
    await compose.fill('do not read this first draft ')
    await page.waitForTimeout(480)
    assert.equal(requests.length,0)
    await compose.fill('')
    const close = await helpers()
    await page.getByRole('switch',{name:/Live AI/}).check()
    await close()
    await button('Reply').tap()
    await page.locator('input[type=file]').first().setInputFiles({
      name:'route.txt',mimeType:'text/plain',buffer:Buffer.from('Walking map'),
    })
    await page.locator('.attach-name').waitFor()
    await compose.tap()
    const type=text=>page.keyboard.insertText(text)
    const original='wevcanvfinish teh map '
    await type(original)
    await waitFor(1)
    assert.equal(requests[0].draft,original.trim())
    assert.equal(requests[0].topic,'Trail notes')
    assert.match(requests[0].reply,/bridge/)
    assert.equal(requests[0].recent.length,1)
    await type('thenvwe can walk ')
    await held[0]([['teh','the']])
    await button('Undo AI correction').waitFor()
    const first='wevcanvfinish the map thenvwe can walk '
    assert.equal(await compose.inputValue(),first)
    await waitFor(2)
    await type('dow')
    await held[1]([['wevcanvfinish','we can finish'],['thenvwe','then we']])
    const corrected='we can finish the map then we can walk dow'
    await page.waitForFunction(value=>document.querySelector('.composer-input').value===value,corrected)
    const state=()=>compose.evaluate((el,id)=>({
      focused:el===document.activeElement,start:el.selectionStart,end:el.selectionEnd,
      saved:localStorage.getItem('feather3-draft-'+id),
    }),a.id)
    assert.deepEqual(await state(),{focused:true,start:corrected.length,end:corrected.length,saved:corrected})
    await button('Undo AI correction').tap()
    assert.equal(await compose.inputValue(),first+'dow')
    await type('n tovthe river ')
    await waitFor(3)
    await held[2]([['wevcanvfinish','we can finish'],['thenvwe','then we'],['tovthe','to the']])
    await page.waitForFunction(()=>document.querySelector('.composer-input').value.endsWith('to the river '))
    assert.equal(await compose.inputValue(),first+'down to the river ')
    assert.equal(await page.locator('.attach-name').textContent(),'route.txt')
    const back = await helpers()
    await page.getByRole('switch',{name:/Live AI/}).uncheck()
    await back()
    await compose.fill('wevcanvfinish writing again ')
    await page.waitForTimeout(1550)
    assert.equal(requests.length,3)
  })
}
