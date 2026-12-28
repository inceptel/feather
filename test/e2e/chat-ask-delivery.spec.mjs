import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './conversationFixture.mjs'

test('Enter waits for a directory refresh and rejects a different chat with the same title',async t=>{
  const {page,a,open,button}=await setup(t,'chromium')
  const gate=Promise.withResolvers()
  await page.route('**/api/sessions?limit=2000',async r=>{
    await gate.promise
    return r.fulfill({json:{sessions:[{id:randomUUID(),title:'Juniper field guide',agent:'codex'}]}})
  })
  await open(a.id)
  await page.locator('.chat-info strong, .topbar-title strong',{hasText:'Trail notes'}).waitFor()
  await button('Ask').tap()
  const prompt=page.getByRole('textbox',{name:'Your request'})
  await prompt.fill('Juniper field guide: Revise the introduction.')
  await button('Send to Juniper field guide').waitFor()
  await prompt.press('Enter')
  await button('Checking chat').waitFor()
  gate.resolve()
  await page.getByText('The matches changed.',{exact:false}).waitFor()
  assert.equal(await prompt.inputValue(),'Juniper field guide: Revise the introduction.')
  assert.ok(page.url().endsWith(a.id))
  await button('Close Ask').tap()
})

test('message search suggests a choice, leaves the current draft alone and works on a narrow phone',async t=>{
  const {page,a,b,open,button,compose}=await setup(t,'webkit')
  await page.setViewportSize({width:320,height:590})
  const queries=[]
  await page.route('**/api/sessions?limit=60&q=*',r=>{
    queries.push(new URL(r.request().url()).searchParams.get('q'))
    return r.fulfill({json:{sessions:[{id:b.id,match:{count:2,snippet:[]}}]}})
  })
  await open(a.id)
  const title=page.locator('.chat-info strong, .topbar-title strong',{hasText:'Trail notes'})
  await title.waitFor()
  assert.ok((await title.boundingBox()).width>60)
  await button('Chat actions').tap()
  const sheet=page.locator('dialog.sheet')
  await sheet.evaluate(el=>Promise.all(el.getAnimations().map(anim=>anim.finished)))
  const menu=await sheet.boundingBox()
  assert.ok(menu.x>=0 && menu.x+menu.width<=320 && menu.y+menu.height<=590,JSON.stringify(menu))
  assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth && (el.scrollHeight<=el.clientHeight || ['auto','scroll'].includes(getComputedStyle(el).overflowY))))
  await button('Close menu').tap()
  await page.locator('.sheet-inner').waitFor({state:'hidden'})
  await compose.fill('Find the creek crossing')
  await button('Ask').tap()
  const prompt=page.getByRole('textbox',{name:'Your request'})
  await prompt.fill('Do we have a compass?')
  await page.getByText(/2 messages ·/).waitFor()
  assert.deepEqual(queries,['compass'])
  await prompt.press('Enter')
  assert.ok(page.url().endsWith(a.id))
  await button('Open Juniper field guide without sending').tap()
  await page.getByText('The new cover is in the print folder.').waitFor()
  await open(a.id)
  await title.waitFor()
  await page.waitForFunction(()=>document.querySelector('.composer-input')?.value==='Find the creek crossing')
})

test('recorded fallback stops tracks, accepts a transcript and never posts a chat message automatically',async t=>{
  const {page,a,open,button}=await setup(t,'chromium')
  await page.addInitScript(()=>{
    window.SpeechRecognition=window.webkitSpeechRecognition=undefined
    window.stops=0
    navigator.mediaDevices.getUserMedia=async()=>({getTracks:()=>[{stop(){window.stops++}}]})
    window.MediaRecorder=class {
      constructor(stream){this.stream=stream;this.mimeType='audio/webm'}
      start(){this.state='recording'}
      stop(){
        this.state='inactive'
        this.ondataavailable({data:new Blob(['sample'])})
        queueMicrotask(()=>this.onstop())
      }
    }
  })
  const uploads=[]
  await page.route('**/api/transcribe',r=>{
    uploads.push(r.request().postDataBuffer().toString())
    return r.fulfill({json:{transcript:'Where is the Juniper field guide?'}})
  })
  await open(a.id)
  await button('Ask').tap()
  await button('Dictate request').tap()
  await page.getByText(/Recording ·/).waitFor()
  await button('Stop dictation').tap()
  await button('Send to Juniper field guide').waitFor()
  assert.deepEqual(uploads,['sample'])
  assert.ok(await page.evaluate(()=>window.stops>0))
  assert.ok(page.url().endsWith(a.id))
  await button('Close Ask').tap()
})
