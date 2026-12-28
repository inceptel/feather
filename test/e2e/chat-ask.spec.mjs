import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './conversationFixture.mjs'

const field = page => page.getByRole('textbox',{name:'Your request'})
async function waitForChat(page,title='Trail notes') {
  await page.locator('.chat-info strong, .topbar-title strong',{hasText:title}).waitFor()
}

for(const engine of ['webkit','chromium']) {
  test(engine + ' · Ask preloads a chat and sends once, with a retry after an unconfirmed response',async t=>{
    const {page,a,b,open,button,compose}=await setup(t,engine)
    const sent=[]
    await page.route('**/api/sessions/*/send',route=>{
      const req=route.request()
      sent.push({body:req.postDataJSON().text,id:req.headers()['x-feather-message-id'],path:new URL(req.url()).pathname})
      return route.fulfill({ json:{ ok:sent.length>1 } })
    })
    await open(a.id)
    await waitForChat(page)
    await compose.fill('Save this draft')
    await button('Ask').tap()
    const prompt=field(page)
    const peek=page.waitForResponse(r=>r.url().includes('/'+b.id+'/messages?limit=16&before=0'))
    await prompt.fill('Where is the Juniper field guide?')
    await peek
    assert.deepEqual(sent,[])
    assert.ok(page.url().endsWith(a.id))
    await button('Send to Juniper field guide').waitFor()
    await prompt.press('Enter')
    await waitForChat(page,'Juniper field guide')
    await button('Retry').waitFor()
    assert.equal(sent.length,1)
    assert.equal(sent[0].path,'/api/sessions/'+b.id+'/send')
    assert.equal(sent[0].body,'Where is the Juniper field guide?')
    assert.ok(sent[0].id)
    await page.reload({waitUntil:'domcontentloaded'})
    await button('Retry').waitFor()
    assert.equal(sent.length,1)
    await button('Retry').tap()
    await page.getByText('Submitted to Juniper field guide').waitFor()
    assert.deepEqual(sent[0],sent[1])
    await open(a.id)
    await waitForChat(page)
    assert.equal(await compose.inputValue(),'Save this draft')
  })

  test(engine + ' · a late directory cannot pick a new chat for Enter',async t=>{
    const {page,a,b,open,button}=await setup(t,engine)
    let held
    const response=new Promise(resolve=>{held=resolve})
    await page.route('**/api/sessions?limit=2000',async r=>{
      await response
      return r.fulfill({json:{sessions:[{id:b.id,title:'Aster walking map',agent:'codex'}]}})
    })
    await open(a.id)
    await waitForChat(page)
    await button('Ask').tap()
    const prompt=field(page)
    await prompt.fill('Where is the Aster walking map?')
    await button('Show matching chats').waitFor()
    await prompt.press('Enter')
    held()
    await button('Send to Aster walking map').waitFor()
    assert.ok(page.url().endsWith(a.id))
    await button('Open Aster walking map without sending').tap()
    await waitForChat(page,'Juniper field guide')
    // Unhandled sends would fail the fixture.
  })

  test(engine + ' · speech can change the match repeatedly without submitting',async t=>{
    const {page,a,open,button}=await setup(t,engine)
    await page.addInitScript(()=>{
      window.SpeechRecognition=class {
        start(){window.hear=text=>this.onresult({results:[[{transcript:text}]]});this.onstart()}
        stop(){this.onend()}
        abort(){this.onend()}
      }
    })
    await open(a.id)
    await waitForChat(page)
    await page.keyboard.press('Control+k')
    await button('Dictate request').tap()
    await page.evaluate(()=>window.hear('Where is the Juniper field guide?'))
    await button('Send to Juniper field guide').waitFor()
    assert.ok(await button('Send to Juniper field guide').isDisabled())
    await page.evaluate(()=>window.hear('Open trail notes'))
    await button('Stop dictation').tap()
    await button('Open Trail notes').first().waitFor()
    await field(page).press('Enter')
    await page.getByRole('dialog',{name:'Ask'}).waitFor({state:'hidden'})
    assert.ok(page.url().endsWith(a.id))
    await page.evaluate(()=>window.hear('A late result'))
    assert.equal(await page.locator('.composer-input').inputValue(),'')
  })
}
