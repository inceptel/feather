import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './mobileFixture.mjs'

for (const engine of ['webkit','chromium']) {
  test(engine + ' · open files form a tree across chats, reload, PDF page changes, and parent closure',async t => {
    const {page,a,b,open,touch} = await setup(t,engine)
    await open(a.externalId)
    await page.locator('.chat-column .msg-assistant').waitFor()
    assert.equal(new URL(page.url()).hash,'#'+a.id)
    await page.locator('.composer-input').fill('Draft A')
    await page.getByRole('link',{name:'report'}).tap()
    const frame = page.frameLocator('iframe.reading-frame')
    await frame.getByText('Details').tap()
    await page.locator('.document h1').waitFor()
    await page.getByRole('link',{name:'Appendix'}).tap()
    await page.locator('[data-pdf-page="1"] canvas').waitFor()
    assert.equal(await page.locator('.pdf-page').count(),7)
    assert.ok(await page.locator('.pdf-page canvas').count() < 7)
    await touch('Next page')
    await page.waitForFunction(() => document.querySelector('.pdf-controls input').value === '2')
    // A force-closed phone app runs no Solid cleanup. Page changes must be
    // durable while the PDF is still open, before a tab switch or reload.
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('feather.mobile.workspace.1'))
      .groups[0].tabs.find(t => t.target.endsWith('/book.pdf')).position), 2)
    await page.reload({waitUntil:'domcontentloaded'})
    await page.locator('[data-pdf-page="2"] canvas').waitFor()
    assert.equal(await page.getByLabel('Page number').inputValue(),'2')
    await touch('Zoom in')
    assert.equal(await page.getByLabel('Fit to width').innerText(),'150%')
    await touch('Back to Details')
    await touch('Back to report')
    await touch('Back to Story plan for autumn')
    await touch('Chat actions')
    const depths = () => page.locator('.tab-child').evaluateAll(rows => rows.map(row => +row.dataset.level))
    assert.deepEqual(await depths(),[0,1,2])
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    await page.reload({waitUntil:'domcontentloaded'})
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller))
    await touch('Chat actions')
    await page.locator('.tab-child').first().waitFor()
    assert.deepEqual(await depths(),[0,1,2])
    await page.locator('.tab-child .hit-row').nth(2).tap()
    await page.locator('[data-pdf-page="2"] canvas').waitFor()
    assert.equal(await page.getByLabel('Page number').inputValue(),'2')
    await touch('Back to Details')
    await page.getByRole('link',{name:'Return'}).tap()
    await frame.getByText('Details').waitFor()
    await touch('Back to Story plan for autumn')
    await touch('Chat actions')
    assert.deepEqual(await depths(),[0,1,2])
    await touch('Close Details')
    assert.deepEqual(await depths(),[0,1])
    await touch('Close menu')
    assert.equal(await page.locator('.composer-input').inputValue(),'Draft A')
    await page.getByRole('link',{name:'source'}).tap()
    await frame.getByText('External source').waitFor()
    assert.equal(await page.getByRole('link',{name:'Open in browser'}).getAttribute('href'),'https://example.org/study')
    await touch('Back to Story plan for autumn')
    await touch('Chats')
    await page.getByText('Second project',{exact:true}).tap()
    await page.locator('.composer-input:enabled').waitFor()
    assert.equal(new URL(page.url()).hash,'#'+b.id)
    assert.equal(await page.locator('.composer-input').inputValue(),'')
    await touch('Chat actions')
    assert.equal(await page.locator('.tab-child').count(),0)
    assert.equal(await page.getByText('Open files',{exact:true}).count(),0)
    await touch('Close menu')
    await touch('Chats')
    await page.getByText('Story plan for autumn',{exact:true}).tap()
    await touch('Chat actions')
    assert.equal(await page.locator('.tab-child').count(),3)
    assert.equal(await page.locator('.composer-input').inputValue(),'Draft A')
    await touch('Files')
    await page.locator('.file-row').first().waitFor()
    await touch('Project folder')
    await page.locator('.file-row').filter({ hasText:'book.pdf' }).waitFor()
    await touch('Chat')
    assert.equal(new URL(page.url()).hash, '#'+a.id)
    assert.equal(await page.locator('.phone-dock').count(),0)
    assert.equal(await page.locator('.composer-input').inputValue(),'Draft A')
  })
  test(engine + ' · opening an idle terminal resumes once and Back returns to the chat',async t => {
    const {page,a,open,touch,button} = await setup(t,engine,false,'block')
    let resumes = 0
    await page.route('**/api/sessions/'+a.id+'/resume', route => {
      assert.equal(route.request().method(),'POST')
      ++resumes
      return route.fulfill({ json:{ ok:true } })
    })
    await page.route(/\/api\/sessions\?/, async route => {
      const response = await route.fetch()
      const json = await response.json()
      for (const s of json.sessions) if (s.id === a.id) s.hasTmux = !!resumes
      await route.fulfill({ response, json })
    })
    await page.routeWebSocket(/\/api\/terminal\?/, () => {})
    await open(a.id)
    await page.locator('.composer-input:enabled').fill('Still here')
    for (let i=0; i<2; ++i) {
      await touch('Chat actions')
      assert.equal(await button('Interrupt').count(),0)
      await touch('Terminal')
      await page.locator('.terminal-host canvas').first().waitFor()
      assert.equal(resumes,1)
      await touch('Chat')
      assert.equal(new URL(page.url()).hash,'#'+a.id)
      assert.equal(await page.locator('.composer-input').inputValue(),'Still here')
    }
  })
  test(engine + ' · shortcut, search hits, native back, and the complete library',async t => {
    const {page,open,touch,b} = await setup(t,engine)
    await open('search')
    await page.locator('.library-item').first().waitFor()
    assert.equal(await page.locator('.library-item').count(),2)
    await page.getByLabel('Search chats and messages').fill('rendezvous')
    await page.locator('.excerpt mark').first().tap()
    await page.locator('.match-focus').waitFor()
    assert.equal(new URL(page.url()).hash,'#'+b.id)
    await page.goBack()
    await page.locator('.excerpt mark').first().waitFor()
    await touch('Clear search')
    assert.equal(await page.getByRole('navigation',{name:'Filter chats'}).count(),0)
    await touch('Show automated and helper chats')
    assert.equal(await page.locator('.library-item').count(),3)
    await touch('Hide automated and helper chats')
    assert.equal(await page.locator('.library-item').count(),2)
    await touch('New chat')
    await page.locator('dialog[open]').waitFor()
    await touch('Close menu')
    await touch('More')
    await page.locator('.install-card').waitFor()
    assert.equal(await page.getByRole('link',{name:'Earlier chat history'}).count(),0)
    assert.equal(await page.getByRole('link',{name:'Wiki'}).getAttribute('href'),'?layout=desktop#wiki')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false)
  })
}

test('Sign-in redirect during a send leaves the draft ready to retry', async t => {
  const {page,open,touch,a} = await setup(t,'chromium')
  const attempts = []
  await page.route('**/send', r => {
    attempts.push(r.request().headers()['x-feather-message-id'])
    if (attempts.length===1) return r.fulfill({status:200,contentType:'text/html',body:'<p>Sign in</p>'})
    return r.fulfill({json:{ok:true}})
  })
  await open(a.id)
  await page.locator('.composer-input:enabled').fill('A private draft')
  await touch('Send')
  await page.getByText(/Sign in to Feather again/).waitFor()
  assert.equal(await page.locator('.composer-input').inputValue(),'A private draft')
  await page.reload({waitUntil:'domcontentloaded'})
  await page.locator('.composer-input:enabled').waitFor()
  assert.equal(await page.locator('.composer-input').inputValue(),'A private draft')
  await touch('Send')
  await page.waitForFunction(() => !document.querySelector('.composer-input').value)
  assert.ok(attempts[0])
  assert.deepEqual(attempts,[attempts[0],attempts[0]])
})

test('A pending upload is reattached at the same mount without sending anything',async t => {
  const {page,open,a} = await setup(t,'chromium')
  await open()
  await page.locator('.library-item').first().waitFor()
  await page.evaluate(id => new Promise((resolve,reject) => {
    const req = indexedDB.open('feather-media-outbox',1)
    req.onupgradeneeded = () => req.result.createObjectStore('items',{keyPath:'id'}).createIndex('scope',['boxId','sessionId'])
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const tx = req.result.transaction('items','readwrite')
      tx.objectStore('items').put({id:'local-id',boxId:'local',sessionId:id,kind:'file',status:'draft',name:'saved draft.md',blob:new Blob(['Draft'])})
      tx.oncomplete = () => { req.result.close(); resolve(true) }
    }
  }),a.id)
  await open(a.id)
  await page.getByText('saved draft.md',{exact:true}).waitFor()
  await page.reload({waitUntil:'domcontentloaded'})
  await page.getByText('saved draft.md',{exact:true}).waitFor()
})

test('Desktop resolves an alias to the canonical conversation and keeps unknown bookmarks on this site',async t => {
  const {page,a,open} = await setup(t,'chromium',true)
  await open(a.externalId)
  await page.locator('.app-shell .msg-assistant').waitFor()
  assert.equal(new URL(page.url()).hash,'#'+a.id)
  await page.waitForFunction(() => document.title === 'Story plan for autumn')
  const old = randomUUID()
  const otherSites = []
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/legacy/')) otherSites.push(req.method()) })
  await page.goto(new URL('/?from=bookmark#'+old,page.url()).href,{waitUntil:'domcontentloaded'})
  await page.locator('.app-shell').waitFor()
  assert.equal(new URL(page.url()).hash,'#'+old)
  assert.deepEqual(otherSites,[])
})

test('An old confirmation cannot erase a second draft written after leaving the conversation',async t => {
  const {page,open,touch,a} = await setup(t,'chromium')
  let pending
  await page.route('**/send', r => { pending = r })
  await open(a.id)
  await page.locator('.composer-input:enabled').fill('First note')
  const attempt = page.waitForRequest('**/send')
  await touch('Send')
  await attempt
  await touch('Chats')
  await page.locator('.library-item .hit-row').filter({ hasText:'Story plan for autumn' }).first().tap()
  await page.locator('.composer-input:enabled').fill('Next draft')
  await pending.fulfill({ json:{ ok:true } })
  await page.waitForFunction(id => localStorage.getItem('feather.delivery.'+id) === null,a.id)
  await page.reload({waitUntil:'domcontentloaded'})
  await page.locator('.composer-input:enabled').waitFor()
  assert.equal(await page.locator('.composer-input').inputValue(),'Next draft')
})

test('Closing a chat releases the microphone and recovers its unsent recording only in that chat',async t => {
  const {a,b,open,page,touch} = await setup(t,'chromium')
  await page.route('**/api/health',r => r.fulfill({ json:{capabilities:{transcription:true}} }))
  await page.addInitScript(() => {
    window.track = { active:false, stop(){this.active=false} }
    const stream = {getTracks:() => [window.track]}
    Object.defineProperty(navigator,'mediaDevices',{value:{
      getUserMedia:async () => { window.track.active=true;return stream },
    }})
    window.MediaRecorder = class {
      constructor(stream){this.stream=stream;this.mimeType='audio/webm'}
      start(){this.state='recording'}
      stop(){
        this.state='inactive'
        queueMicrotask(() => { this.ondataavailable({data:new Blob(['voice'.repeat(500)])});this.onstop() })
      }
    }
  })
  await open(a.id)
  await page.locator('.composer-input:enabled').waitFor()
  await touch('Record voice memo')
  await page.getByLabel('Stop recording').waitFor()
  assert.equal(await page.evaluate(() => window.track.active),true)
  await touch('Chats')
  await page.waitForFunction(() => window.track.active === false)
  await page.getByText('Second project',{exact:true}).tap()
  await page.locator('.composer-input:enabled').waitFor()
  assert.equal(await page.locator('.composer-status-bar').count(),0)
  assert.equal(new URL(page.url()).hash,'#'+b.id)
  await touch('Chats')
  await page.getByText('Story plan for autumn',{exact:true}).tap()
  await page.getByText('Saved voice memo. Retry to transcribe.').waitFor()
  await page.getByRole('button',{name:'Download',exact:true}).waitFor()
})

for (const engine of ['webkit','chromium']) {
  test(engine + ' · text search opens the exact hit 2 pages back and normal paging holds the reading position', async t => {
    const { page, open, a, b, touch } = await setup(t, engine)
    for (let i=0;i<248;i++) {
      const role = i % 16 === 0 ? 'user' : 'assistant'
      b.say('Unrelated entry '+i,role)
      if (i<146) a.say('Current entry '+i,role)
    }
    await open()
    await page.getByLabel('Search chats and messages').fill('rendezvous')
    await page.locator('.excerpt mark').first().tap()
    await page.locator('.match-focus').filter({ hasText:'Rendezvous in the mountains' }).waitFor()
    const inView = await page.locator('.match-focus').evaluate(el => {
      const item = el.getBoundingClientRect()
      const box = el.closest('.scroll-body').getBoundingClientRect()
      return item.top >= box.top && item.bottom <= box.bottom
    })
    assert.ok(inView)
    await touch('Close search')
    await touch('Chats')
    await touch('Clear search')
    await page.getByText('Story plan for autumn',{exact:true}).first().tap()
    const older = page.getByRole('button',{name:'Load earlier messages'})
    const scroll = page.locator('.thread .scroll-body')
    await older.waitFor()
    await scroll.evaluate(el => el.scrollTop=0)
    await page.locator('.jump-bottom-btn').waitFor()
    const first = page.locator('.chat-column [data-message-id]').first()
    const id = await first.getAttribute('data-message-id')
    const y = await first.evaluate(el=>el.getBoundingClientRect().top)
    await older.tap()
    await page.getByText('Please collect the notes.').waitFor()
    const adjusted = await page.locator('[data-message-id="'+id+'"]').evaluate(el=>el.getBoundingClientRect().top)
    assert.ok(Math.abs(y-adjusted)<8, 'moved from '+y+' to '+adjusted)
    assert.equal((await page.locator('.jump-bottom-btn').innerText()).includes('new'), false)
  })
}

for (const engine of ['webkit','chromium']) test(engine+' · Prompts only leaves his own messages, and each leads to its reply',async t=>{
  const {page,a,open,touch}=await setup(t,engine)
  await open(a.id)
  await page.locator('.msg-assistant').first().waitFor()
  await touch('Chat actions')
  await touch('Prompts only')
  await page.locator('.prompts-only-bar').waitFor()
  assert.equal(await page.locator('.msg-assistant').count(),0)
  assert.equal(await page.locator('.msg-user').count(),1)
  await page.getByText('View reply').tap()
  await page.locator('.msg-assistant').first().waitFor()
  assert.equal(await page.locator('.prompts-only-bar').count(),0)
})
