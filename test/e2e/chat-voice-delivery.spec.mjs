import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './conversationFixture.mjs'
import { readNote } from '../../frontend/src/replies/format.ts'

for (const engine of ['chromium','webkit']) {
  test(engine + ' · an unconfirmed voice reply survives a reload without sending on reconnect', async t => {
    const { page, a, open, button, compose } = await setup(t, engine)
    a.say('We could walk down to the creek.')
    await page.route('**/api/health',r => r.fulfill({ json:{capabilities:{transcription:true}} }))
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
      })
      window.MediaRecorder = class {
        constructor(stream) { this.stream = stream; this.mimeType = 'audio/webm' }
        start() { this.state = 'recording' }
        stop() {
          this.state = 'inactive'
          this.ondataavailable({ data: new Blob([new Uint8Array(1600)]) })
          this.onstop()
        }
      }
    })
    let transcriptions = 0
    const release = Promise.withResolvers()
    const sent = []
    await page.route('**/api/transcribe', async route => {
      transcriptions++
      await release.promise
      return route.fulfill({ json: { transcript: 'Take the footbridge.' } })
    })
    await page.route('**/api/sessions/*/send', route => {
      const req = route.request()
      sent.push({ id: req.headers()['x-feather-message-id'], body: req.postDataJSON().text })
      return route.fulfill({ json: { ok: sent.length > 1 } })
    })
    await open(a.id)
    await button('Reply').tap()
    await compose.fill('Agreed.')
    await button('Record voice memo').tap()
    await button('Stop recording').waitFor()
    await Promise.all([page.waitForRequest('**/api/transcribe'), button('Send').tap()])
    await compose.fill('My next question')
    release.resolve()
    await page.locator('.composer-status-bar').filter({ hasText: /confirm|failed/i }).waitFor()
    await button('Retry').waitFor({ timeout: 2500 })
    assert.equal(sent.length, 1)
    assert.ok(sent[0].id)
    assert.equal(readNote(sent[0].body).text, 'Agreed. Take the footbridge.')
    assert.equal(readNote(sent[0].body).note.replyTo.text, 'We could walk down to the creek.')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await button('Retry').waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await button('Cancel reply').waitFor()
    await page.waitForTimeout(100)
    assert.equal(sent.length, 1)
    assert.equal(await compose.inputValue(), 'My next question')
    await button('Retry').tap()
    await page.locator('.msg-user .reply-preview').first().waitFor()
    await button('Cancel reply').waitFor({ state: 'detached' })
    await page.locator('.composer-status-bar').waitFor({ state: 'detached' })
    assert.equal(await compose.inputValue(), 'My next question')
    assert.equal(transcriptions, 1)
    assert.equal(sent.length, 2)
    assert.deepEqual(sent[0], sent[1])
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByText('We could walk down to the creek.', {exact:true}).waitFor()
    assert.equal(await button('Retry').count(), 0)
    assert.equal(await compose.inputValue(), 'My next question')
  })
}
