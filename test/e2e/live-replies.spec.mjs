import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'

const counter = `<!doctype html>
  <h1>Counter</h1><button id="points" onclick="this.textContent=1+Number(this.textContent)">0</button>`

for (const [engine,desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  const name = engine + (desktop ? ' desktop' : ' phone')
  test(name + ' · a local page waits for a click and keeps its state when pinned, expanded and updated', async t => {
    const {page,a,b,root,open,button} = await setup(t,engine,desktop)
    fs.writeFileSync(path.join(root,'score.html'), counter)
    const watched = []
    page.on('request', r => { if (r.url().includes('score.live.json')) watched.push(r.url()) })
    a.say('Example in code only. `[Example](./score.html#live)`')
    a.say('[Do not run](./score.html#live)','user')
    a.say('[Web page](https://example.org/page.html#live)')
    await open(a.id)
    await page.getByText('Web page',{exact:true}).waitFor()
    assert.equal(await page.locator('.live-card').count(),0)
    a.say('[Score](./score.html#live)')
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await button('Open here · Score').waitFor()
    assert.equal(await page.locator('.live-card iframe').count(),0)
    await button('Open here · Score').click()
    const player = page.frameLocator('.live-card iframe')
    const score = player.locator('#points')
    const live = page.locator('.live-card')
    const file = (name, text) => page.locator('.composer input[type=file]').setInputFiles({
      name,mimeType:'text/plain',buffer:Buffer.from(text),
    })
    await player.getByText('Counter').waitFor()
    const original = await score.elementHandle()
    assert.equal(await score.evaluate(() => {
      try { return !!parent.document } catch { return false }
    }), false)
    await file('private.txt','Private draft')
    await score.click()
    assert.equal(await score.textContent(),'1')
    assert.equal(await score.evaluate(() => typeof window.feather.emit), 'undefined')
    assert.equal(await page.locator('.attach-chip').count(),1)
    if (desktop) {
      await page.locator('.composer-input').evaluate(el=>{
        const dt = new DataTransfer()
        dt.items.add(new File(['A single drop'],'drag.txt',{type:'text/plain'}))
        el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))
      })
      await page.locator('.attach-chip').filter({ hasText:'drag.txt' }).waitFor()
      assert.equal(await page.locator('.attach-chip').count(),2)
    }
    await button('Pin').click()
    await live.locator('[aria-label="Expand"]').click()
    if (desktop) {
      await score.focus()
      await page.keyboard.press('Escape')
      await button('Unpin').waitFor()
    } else await button('Shrink').click()
    assert.equal(await live.getAttribute('data-place'),'pinned')
    await page.locator('.composer-input').fill('Keep my draft')
    a.say('A new answer has arrived.')
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await page.getByText('A new answer has arrived.').waitFor()
    assert.equal(await page.locator('.composer-input').inputValue(),'Keep my draft')
    assert.equal(await score.evaluate((el,node)=>el===node,original),true)
    assert.equal(await score.textContent(),'1')
    await button('Close preview').click()
    await button('Open here · Score').click()
    await player.getByText('Counter').waitFor()
    assert.equal(await score.textContent(),'0')
    assert.deepEqual(watched,[])
    await page.evaluate(id=>location.hash=id,b.id)
    await page.getByText('Rendezvous in the mountains').waitFor()
    assert.equal(await live.count(),0)
    assert.equal(await page.locator('.attach-chip').count(),0)
  })

  test(name + ' · a paused frame replaces only the previous frame and survives reload', async t => {
    const {page,a,root,base,open,button} = await setup(t,engine,desktop,'block')
    fs.copyFileSync(new URL('./solid.webm', import.meta.url), path.join(root,'cut.webm'))
    a.say('[Review](./cut.webm#live)')
    await open(a.id)
    const film = page.locator('.live-card video')
    const chip = page.locator('.film-frame')
    const chips = page.locator('.attach-chip')
    const text = page.locator('.composer-input')
    await film.waitFor()
    await text.fill('Hold this shot')
    await page.locator('.composer input[type=file]').setInputFiles({
      name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('keep this too'),
    })
    await film.evaluate(async v=>{ v.muted=true; await v.play() })
    await page.waitForFunction(()=>document.querySelector('.live-card video').currentTime>.1)
    await film.evaluate(v=>v.pause())
    await chip.waitFor()
    await page.waitForFunction(()=>document.querySelector('.film-frame img').naturalWidth>0)
    assert.equal(await chips.count(),2)
    await button('Pin').click()
    await film.evaluate(v=>v.currentTime=3.25)
    await chip.getByText(/00:00:03\.250/).waitFor()
    assert.equal(await chip.count(),1)
    assert.equal(await chips.count(),2)
    assert.equal(await text.inputValue(),'Hold this shot')
    await page.reload({waitUntil:'domcontentloaded'})
    await chip.getByText(/00:00:03\.250/).waitFor()
    assert.equal(await text.inputValue(),'Hold this shot')
    assert.equal(await chips.count(),2)
    await chip.locator('.attach-x').click()
    await button('Frame on pause').click()
    await film.evaluate(async v=>{ v.muted=true; await v.play() })
    await page.waitForFunction(()=>document.querySelector('.live-card video').currentTime>.12)
    await film.evaluate(v=>v.pause())
    await button('Add frame').waitFor()
    assert.equal(await chip.count(),0)
    await button('Add frame').click()
    await chip.waitFor()
    const timecode = (await chip.locator('.attach-name').innerText()).split(' · ')[0]
    const sent=[], uploads=[]
    await page.route(base+'/api/upload', route => {
      const type = route.request().headers()['content-type']
      uploads.push(type)
      return route.fulfill({json:{path:root+(type==='image/jpeg'?'/image.jpg':'/notes.txt')}})
    })
    await page.route(base+'/api/sessions/'+a.id+'/send', route => {
      sent.push(route.request().postDataJSON().text)
      return route.fulfill({json:{ok:true}})
    })
    await button('Send').click()
    await chip.waitFor({state:'detached'})
    assert.deepEqual(uploads.sort(),['image/jpeg','text/plain'])
    assert.equal(sent.length,1)
    assert.ok(sent[0].startsWith('Hold this shot\n'))
    assert.ok(sent[0].includes('Frame at '+timecode+' from '+root+'/cut.webm\n[Attached image: '+root+'/image.jpg]'))
    assert.ok(sent[0].includes('[Attached file: '+root+'/notes.txt]'))
  })
}

for (const [engine,desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  test(engine + (desktop ? ' desktop' : ' phone') + ' · the regular video viewer makes automatic frames optional', async t => {
    const {page,a,root,open,button} = await setup(t,engine,desktop)
    fs.copyFileSync(new URL('./solid.webm', import.meta.url),path.join(root,'take.webm'))
    a.say('[Footage](./take.webm)')
    await open(a.id)
    await button('Review here · Footage').waitFor()
    assert.equal(await page.locator('.live-card').count(),0)
    await page.getByRole('link',{name:'Footage',exact:true}).click()
    const video = page.locator('.frame-review video')
    const chip = page.locator('.film-frame')
    await video.waitFor()
    assert.equal(await button('Frame on pause').getAttribute('aria-pressed'),'false')
    await video.evaluate(async v=>{ v.muted=true; await v.play() })
    await page.waitForFunction(()=>document.querySelector('.frame-review video').currentTime>.08)
    await video.evaluate(v=>v.pause())
    await page.waitForFunction(()=>!document.querySelector('.frame-add').disabled)
    assert.equal(await chip.count(),0)
    await button('Frame on pause').click()
    await video.evaluate(v=>v.currentTime=2.1)
    await chip.waitFor({state:'attached'})
    await button(desktop ? 'Close file preview' : 'Close tab').click()
    await chip.getByText(/00:00:02\.100/).waitFor()
    assert.equal(await chip.count(),1)
    await button('Review here · Footage').click()
    await page.locator('.live-card video').waitFor()
    assert.equal(await button('Frame on pause').getAttribute('aria-pressed'),'true')
    assert.equal(await chip.count(),1)
  })
}

test('pressing Send as a paused seek finishes waits for the replacement frame', async t => {
  const {page,a,base,root,open,button} = await setup(t,'chromium',false,'block')
  fs.copyFileSync(new URL('./solid.webm', import.meta.url),path.join(root,'rapid.webm'))
  a.say('[Rapid](./rapid.webm#live)')
  await open(a.id)
  const video=page.locator('.live-card video'), frame=page.locator('.film-frame')
  const sent=[]
  await page.route(base+'/api/upload',r => r.fulfill({json:{path:root+'/image.jpg'}}))
  await page.route(base+'/api/sessions/'+a.id+'/send',r => {
    sent.push(r.request().postDataJSON().text)
    return r.fulfill({json:{ok:true}})
  })
  await video.evaluate(async v=>{ v.muted=true; await v.play() })
  await page.waitForFunction(()=>document.querySelector('.live-card video').currentTime>.08)
  await video.evaluate(v=>v.pause())
  await frame.waitFor()
  await page.locator('.composer-input').fill('Use this frame')
  await video.evaluate(v=>{
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function(cb, ...args) {
      encode.call(this, jpeg => setTimeout(()=>cb(jpeg),250), ...args)
    }
    v.addEventListener('seeked',()=>document.querySelector('.composer [aria-label="Send"]').click(),{once:true})
    v.currentTime=2.75
  })
  await frame.waitFor({state:'detached'})
  assert.deepEqual(sent,['Use this frame\nFrame at 00:00:02.750 from '+root+'/rapid.webm\n[Attached image: '+root+'/image.jpg]'])
  await button('Close preview').click()
  assert.equal(await frame.count(),0)
})

test('older links wait for a click and the sandbox only receives visibility', async t => {
  const { page, a, root, open, button } = await setup(t, 'chromium')
  fs.writeFileSync(path.join(root, 'list.html'), `
    <p></p><output></output>
    <script>
      feather.on('visibility', visible => document.querySelector('p').textContent = visible ? 'Visible' : 'Hidden')
      try { feather.on('file', () => {}) } catch { document.querySelector('output').textContent = 'File access denied' }
    </script>`)
  a.say('[List](./list.html#live)')
  for (let i = 0; i < 15; i++) a.say('Later note ' + i)
  await open(a.id)
  await page.getByText('Later note 14').waitFor()
  assert.equal(await page.locator('.live-card').count(), 0)
  await button('Open here · List').click()
  const list = page.frameLocator('.live-card iframe')
  await list.getByText('Visible', { exact: true }).waitFor()
  const attach = name => page.locator('.composer input[type=file]').setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from('Test'),
  })
  await list.getByText('File access denied').waitFor()
  await page.locator('.msg-wrap > .scroll-body').evaluate(el => el.scrollTop = el.scrollHeight)
  await list.getByText('Hidden', { exact: true }).waitFor()
  await attach('offscreen.txt')
  await page.locator('.live-card').scrollIntoViewIfNeeded()
  await list.getByText('Visible', { exact: true }).waitFor()
  await attach('private.txt')
  assert.equal(await page.locator('.attach-chip').count(), 2)
  assert.equal(await list.locator('output').textContent(),'File access denied')
})
