import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'
import { readNote } from '../../frontend/src/replies/format.ts'

const original = 'We could walk down to the creek.'
const other = 'The trail map is in the car.'
const transcript = 'Take the footbridge.'
const nextDraft = 'Which map should I bring?'

// Keep the recorder's stop callback asynchronous, as on a phone. No microphone,
// transcription service or agent is needed. The fixture blocks unhandled writes.
async function mockRecorder(page) {
  await page.route('**/api/health',r => r.fulfill({ json:{capabilities:{transcription:true}} }))
  await page.addInitScript(() => {
    const track = { stop() {} }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track] }) },
    })
    window.MediaRecorder = class {
      constructor(stream) { this.stream = stream; this.mimeType = 'audio/webm' }
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        queueMicrotask(() => {
          this.ondataavailable({ data: new Blob([new Uint8Array(1600)]) })
          this.onstop()
        })
      }
    }
  })
}

for (const engine of ['chromium', 'webkit']) {
  for (const changeReply of [false, true]) {
    const outcome = changeReply ? 'keeps a newer draft and reply' : 'clears only the confirmed quote'
    test(engine + ' phone · manual voice Retry after reload and reconnect ' + outcome, async t => {
      const { page, base, a, open, touch, button } = await setup(t, engine, false, 'block')
      a.say(original)
      a.say(other)
      await mockRecorder(page)

      const chat = base + '/api/sessions/' + a.id
      const transcribe = base + '/api/transcribe'
      const hold = Promise.withResolvers()
      let transcriptions = 0
      const sent = []
      await page.route(transcribe, async route => {
        transcriptions++
        await hold.promise
        return route.fulfill({ json: { transcript } })
      })
      await page.route(base + '/api/sessions/*/send', route => {
        const req = route.request()
        sent.push({ url: req.url(), key: req.headers()['x-feather-message-id'], body: req.postDataJSON() })
        // HTTP success without a positive receipt must leave the memo recoverable.
        return route.fulfill({ json: { ok: sent.length === 2 } })
      })

      const input = page.locator('.composer-input')
      const draftQuote = page.locator('.reply-draft span')
      const status = page.locator('.composer-status-bar')
      const retry = status.getByRole('button', { name: 'Retry', exact: true })
      const message = text => page.locator('.msg-assistant').filter({ hasText: text })
      async function refresh(trigger) {
        const [response] = await Promise.all([
          page.waitForResponse(r => r.ok() && r.url().startsWith(chat + '/messages?')),
          trigger(),
        ])
        await response.finished()
      }
      const reload = () => refresh(() => page.reload({ waitUntil: 'domcontentloaded' }))
      async function checkDraft(quote) {
        assert.equal(await input.inputValue(), nextDraft)
        assert.deepEqual(await draftQuote.allTextContents(), quote ? [quote] : [])
      }

      await open(a.id)
      await message(original).locator('.msg-reply').tap()
      const id = await message(original).getAttribute('data-message-id')
      assert.equal(await draftQuote.textContent(), original)
      await input.fill('Agreed.')
      await touch('Record voice memo')
      await button('Stop recording').waitFor()
      try {
        await Promise.all([page.waitForRequest(transcribe), touch('Send')])
        await input.fill(nextDraft)
        assert.deepEqual(sent, [])
      } finally { hold.resolve() }

      await retry.waitFor()
      assert.match(await status.innerText(), /confirm|failed/i)
      assert.equal(sent.length, 1)
      assert.equal(sent[0].url, chat + '/send')
      assert.ok(sent[0].key)
      assert.equal(await page.locator('.msg-user .reply-preview').count(), 0)
      const { text, note } = readNote(sent[0].body.text)
      assert.equal(text, 'Agreed. ' + transcript)
      assert.deepEqual(note?.replyTo, { id, text: original })
      await checkDraft(original)
      if (changeReply) await message(other).locator('.msg-reply').tap()
      const pendingQuote = changeReply ? other : original
      await checkDraft(pendingQuote)

      await reload()
      await retry.waitFor()
      await checkDraft(pendingQuote)
      assert.equal(sent.length, 1, 'Reload must not send')
      // The chat refresh confirms the app processed the online event.
      await page.evaluate(() => window.dispatchEvent(new Event('offline')))
      await page.locator('.phone .offline').waitFor()
      await refresh(() => page.evaluate(() => window.dispatchEvent(new Event('online'))))
      await page.locator('.phone .offline').waitFor({ state: 'detached' })
      assert.equal(sent.length, 1, 'Reconnect must not send')
      assert.equal(transcriptions, 1)
      await checkDraft(pendingQuote)

      const [ack] = await Promise.all([page.waitForResponse(chat + '/send'), retry.tap()])
      await ack.finished()
      assert.equal(sent.length, 2)
      assert.deepEqual(sent[1], sent[0], 'Retry must reuse the destination, receipt and entire body')
      assert.equal(transcriptions, 1, 'Retry must use the saved transcript')
      await page.waitForFunction(sid => localStorage.getItem('feather.delivery.' + sid) === null, a.id)
      await status.waitFor({ state: 'detached' })
      await checkDraft(changeReply ? other : undefined)

      // Echo only the acknowledged send into the fixture's temporary transcript.
      a.say(sent[1].body.text, 'user')
      const delivered = page.locator('.msg-user').filter({ hasText: text })
      const preview = delivered.locator('.reply-preview').getByText(original, { exact: true })
      await preview.waitFor()
      await reload()
      await preview.waitFor()
      assert.equal(await delivered.count(), 1)
      assert.equal(await status.count(), 0)
      await checkDraft(changeReply ? other : undefined)
      assert.equal(transcriptions, 1)
      assert.equal(sent.length, 2)
    })
  }
}

for(const engine of ['chromium','webkit']) {
  test(engine+' phone · a reload during voice delivery keeps the exact files, quote and pending likes',async t=>{
    const {open,page,a,button,touch}=await setup(t,engine,false,'block')
    a.say(original)
    a.say(other)
    await mockRecorder(page)
    const hold=Promise.withResolvers(),request=Promise.withResolvers(),release=Promise.withResolvers()
    const files=[],sent=[]
    let calls=0
    await page.route('**/api/transcribe',async r=>{
      calls++
      await hold.promise
      return r.fulfill({json:{transcript}})
    })
    await page.route('**/api/upload',r=>{
      const name=r.request().headers()['x-filename']
      files.push(name)
      return r.fulfill({json:{path:'/tmp/'+name}})
    })
    await page.route('**/api/sessions/*/send',async r=>{
      const q=r.request()
      sent.push({key:q.headers()['x-feather-message-id'],body:q.postDataJSON().text})
      if(sent.length===1) {
        request.resolve()
        await release.promise
        return r.abort()
      }
      return r.fulfill({json:{ok:true}})
    })
    const msg=text=>page.locator('.msg-assistant').filter({hasText:text})
    const attach=async name=>{
      await page.locator('.composer input[type=file]').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(name)})
      await page.locator('.attach-name',{hasText:name}).waitFor()
    }
    const input=page.locator('.composer-input')
    await open(a.id)
    await msg(original).locator('.msg-like').tap()
    await msg(original).locator('.msg-reply').tap()
    await attach('first.txt')
    await touch('Record voice memo')
    await button('Stop recording').waitFor()
    try {
      await Promise.all([page.waitForRequest('**/api/transcribe'),touch('Send')])
      await msg(other).locator('.msg-reply').tap()
      await msg(other).locator('.msg-like').tap()
      await input.fill(nextDraft)
      await attach('second.txt')
      hold.resolve()
      await Promise.race([request.promise,page.waitForTimeout(5000)])
      assert.equal(sent.length,1)
      assert.ok(sent[0].key)
      const {text,note}=readNote(sent[0].body)
      assert.equal(text,transcript+'\n[Attached file: /tmp/first.txt] (first.txt)')
      assert.equal(note.replyTo.text,original)
      assert.deepEqual(note.thumbsUp.map(q=>q.text),[original])
      assert.deepEqual(files,['first.txt'])
      await page.reload({waitUntil:'domcontentloaded'})
      await button('Retry').waitFor()
    } finally {hold.resolve();release.resolve()}
    await touch('Retry')
    await page.locator('.composer-status-bar').waitFor({state:'detached'})
    await page.waitForFunction(()=>document.querySelectorAll('.attach-name').length===1)
    assert.equal(await page.locator('.attach-name').textContent(),'second.txt')
    assert.equal(await page.locator('.reply-draft span').textContent(),other)
    assert.equal(await input.inputValue(),nextDraft)
    assert.equal(calls,1)
    assert.equal(sent.length,2)
    assert.deepEqual(sent[0],sent[1])
    assert.deepEqual(files,['first.txt'])
    await touch('Send')
    await page.waitForFunction(()=>document.querySelector('.composer-input')?.value==='')
    const next=readNote(sent[2].body)
    assert.equal(next.text,nextDraft+'\n[Attached file: /tmp/second.txt] (second.txt)')
    assert.equal(next.note.replyTo.text,other)
    assert.deepEqual(next.note.thumbsUp.map(q=>q.text),[other])
    assert.deepEqual(files,['first.txt','second.txt'])
    assert.notEqual(sent[2].key,sent[1].key)
  })
}
