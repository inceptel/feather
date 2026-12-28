import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './conversationFixture.mjs'
import { readNote } from '../../frontend/src/replies/format.ts'

test('sending never waits for a check and a late correction cannot replace the next draft',async t=>{
  const {page,a,open,button,compose,helpers}=await setup(t,'chromium')
  const check=Promise.withResolvers()
  const pending=Promise.withResolvers()
  const message=Promise.withResolvers()
  const receipt=Promise.withResolvers()
  await page.route('**/api/health',r=>r.fulfill({json:{capabilities:{typing:true}}}))
  await page.route('**/api/typing/check',async r=>{
    check.resolve(r.request().postDataJSON())
    await pending.promise
    return r.fulfill({json:{edits:[['teh','the']]}})
  })
  await page.route('**/api/sessions/*/send',async r=>{
    message.resolve(r.request().postDataJSON().text)
    await receipt.promise
    return r.fulfill({json:{ok:true}})
  })
  a.say('Cross at the bridge.')
  a.say('Here is another option.')
  await open(a.id)
  await compose.fill('Prior draft. ')
  const close = await helpers()
  await page.getByRole('switch',{name:/Live AI/}).check()
  await close()
  await button('Reply').first().tap()
  await compose.focus()
  await compose.press('End')
  await page.keyboard.insertText('We want teh bridge ')
  const until=async promise=>Promise.race([promise,new Promise((_,reject)=>{
    setTimeout(()=>reject(new Error('Timed out waiting for a request')),5500).unref()
  })])
  assert.equal((await until(check.promise)).draft,'We want teh bridge')
  await compose.press('Enter')
  const {text,note}=readNote(await until(message.promise))
  assert.equal(text,'Prior draft. We want teh bridge')
  assert.equal(note.replyTo.text,'Cross at the bridge.')
  await button('Reply').last().tap()
  await compose.fill('Next draft')
  await page.locator('input[type=file]').first().setInputFiles({
    name:'next.txt',mimeType:'text/plain',buffer:Buffer.from('next file'),
  })
  await page.locator('.attach-name').waitFor()
  pending.resolve()
  receipt.resolve()
  await page.waitForFunction(()=>!document.querySelector('.composer-row .btn-primary')?.disabled)
  assert.equal(await compose.inputValue(),'Next draft')
  assert.equal(await page.locator('.attach-name').textContent(),'next.txt')
  assert.equal(await page.locator('.reply-draft span').textContent(),'Here is another option.')
  assert.equal(await page.evaluate(id=>localStorage.getItem('feather3-draft-'+id),a.id),'Next draft')
  assert.equal(await button('Undo AI correction').count(),0)
})

test('AI checks stay off without a server capability, and removing a like or quote sends nothing',async t=>{
  const {page,a,open,button,compose,helpers}=await setup(t,'webkit')
  await page.addInitScript(()=>localStorage.setItem('feather.helpers.2..typing','on'))
  a.say('Take the shade trail.')
  await open(a.id)
  await button('Thumbs up').tap()
  await button('Remove thumbs up').tap()
  await button('Reply').tap()
  await button('Cancel reply').tap()
  const close = await helpers()
  assert.equal(await page.getByText(/Live typing is unavailable/).count(),0)
  assert.equal(await page.getByRole('switch',{name:/Live AI/}).count(),0)
  await close()
  await compose.fill('We can test teh draft ')
  await page.waitForTimeout(500)
  assert.equal(await button('Turn off AI autocorrect').count(),0)
})
