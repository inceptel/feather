import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'

const format = { title:'Which version should I keep?', options:['The first version','The latest version'] }
const notes = { title:'Anything else to include?' }

function ask(root, session, id, questions) {
  const file = path.join(root,'.codex','sessions','rollout-'+session.externalId+'.jsonl')
  const rows = [
    { type:'function_call', call_id:id, name:'request_user_input_async', arguments:JSON.stringify({ questions }) },
    { type:'function_call_output', call_id:id, output:'{"accepted":true}' },
  ]
  fs.appendFileSync(file, rows.map(payload => JSON.stringify({
    type:'response_item', timestamp:new Date().toISOString(), payload,
  }) + '\n').join(''))
}

for (const [engine,desktop] of [['webkit',false],['chromium',false],['chromium',true]]) {
  test(engine + (desktop ? ' desktop' : ' phone') + ' · answer in chat, preserve drafts and retry without double submission', async t => {
    const {page,a,b,root,base,open,button} = await setup(t,engine,desktop,'block')
    const writes = []
    const send = base + '/api/sessions/' + a.id + '/send'
    await page.route(send, async route => {
      const r = route.request()
      const text = r.postDataJSON().text
      writes.push({id:r.headers()['x-feather-message-id'], text})
      if (writes.length === 1) return route.fulfill({ status:503, json:{error:'Temporarily unavailable'} })
      await new Promise(resolve => setTimeout(resolve,150))
      await route.fulfill({json:{ok:true}})
      a.say(text,'user')
    })
    await open(a.id)
    await page.getByText('Please collect the notes.').first().waitFor()
    assert.equal(await page.locator('.phone').count(),desktop ? 0 : 1)
    const main = page.locator('.composer-input')
    await main.fill('Keep this separate')
    ask(root,a,'first',[format,notes])
    const card = page.locator('#question-first')
    const choice = card.getByRole('button',{name:format.options[1]})
    const first = card.getByLabel('Answer 1')
    const second = card.getByLabel('Answer 2')
    const submit = button('Send answers')
    await card.waitFor()
    assert.equal(await card.locator('[aria-pressed=true]').count(),0)
    assert.ok(await submit.isDisabled())
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth &&
      Array.from(el.querySelectorAll('button,textarea')).every(e => e.offsetWidth >= 44 && e.offsetHeight >= 44)))
    await choice.click()
    assert.equal(await choice.getAttribute('aria-pressed'),'true')
    if (desktop) {
      await choice.press('Space')
      assert.equal(await choice.getAttribute('aria-pressed'),'false')
      await choice.press('Space')
    }
    await first.fill('With a blue cover')
    assert.ok(await submit.isDisabled())
    await second.fill('An index\nand a map')
    await second.evaluate(n => n.setSelectionRange(3,5))
    a.say('Work continues.')
    await page.getByText('Work continues.').first().waitFor()
    assert.ok(await second.evaluate(el => el === document.activeElement && el.selectionStart === 3 && el.selectionEnd === 5))
    await second.press('Escape')
    assert.equal(await main.inputValue(),'Keep this separate')
    await page.reload({waitUntil:'domcontentloaded'})
    await card.waitFor()
    assert.equal(await choice.getAttribute('aria-pressed'),'true')
    assert.equal(await first.inputValue(),'With a blue cover')
    assert.equal(await second.inputValue(),'An index\nand a map')
    assert.equal(await main.inputValue(),'Keep this separate')
    assert.deepEqual(writes,[])
    await submit.click()
    await card.getByRole('alert').waitFor()
    assert.equal(writes.length,1)
    assert.equal(await second.inputValue(),'An index\nand a map')
    assert.equal(await page.locator('.msg-user').count(),1)
    await button('Retry').evaluate(el => {el.click(); el.click()})
    await card.getByText('Answered in chat').waitFor()
    assert.equal(writes.length,2)
    assert.deepEqual(writes[0],writes[1])
    assert.equal(writes[1].id,'question-first')
    assert.deepEqual(JSON.parse(writes[1].text.split('\n')[1]), [
      { answer:'The latest version\n\nWith a blue cover', question:format.title,
        questionItemId:JSON.stringify(['request_user_input_async','first',0]) },
      { answer:'An index\nand a map', question:notes.title,
        questionItemId:JSON.stringify(['request_user_input_async','first',1]) },
    ])
    assert.equal(await page.getByText('send_user_message_question_reply',{exact:false}).count(),0)
    assert.equal(await page.locator('.msg-user').count(),2)
    assert.equal(await main.inputValue(),'Keep this separate')
    assert.equal(await page.locator('.question-jump').count(),0)
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.endsWith('.question-first'))),false)
    await page.reload({waitUntil:'domcontentloaded'})
    await card.getByText('Answered in chat').waitFor()
    await page.locator('.msg-user a[href="#question-first"]').first().click()
    assert.equal(new URL(page.url()).hash,'#'+a.id)
    assert.equal(await card.locator('textarea').count(),0)
    assert.equal(await page.locator('.question-jump').count(),0)
    ask(root,b,'first',[format,notes])
    await open(b.id)
    await first.waitFor()
    assert.equal(await first.inputValue(),'')
    assert.equal(await second.inputValue(),'')
    assert.equal(await choice.getAttribute('aria-pressed'),'false')
    assert.equal(writes.length,2)
  })
}

test('Two queued requests stay independent when answered out of order or from chat history', async t => {
  const {page,root,a,base,open,button} = await setup(t,'webkit',false,'block')
  const writes = []
  await page.route(base+'/api/sessions/'+a.id+'/send', async route => {
    const text = route.request().postDataJSON().text
    writes.push(text)
    await route.fulfill({json:{ok:true}})
    a.say(text,'user')
  })
  ask(root,a,'old',[notes])
  a.say('I already replied from the regular composer.','user')
  ask(root,a,'first',[format])
  ask(root,a,'second',[format])
  a.say('More progress.\n\n'.repeat(60))
  await open(a.id)
  await button('Reply here').waitFor()
  const jump = page.locator('.question-jump')
  const first = page.locator('#question-first')
  const second = page.locator('#question-second')
  assert.match(await jump.innerText(),/2 questions/)
  await jump.tap()
  assert.ok(await first.evaluate(el => el === document.activeElement))
  await jump.tap()
  assert.ok(await second.evaluate(el => el === document.activeElement))
  await second.locator('textarea').fill('Use neither. I will write a third.')
  assert.deepEqual(writes,[])
  await second.getByRole('button',{name:'Send answer'}).tap()
  await second.getByText('Answered in chat').waitFor()
  assert.equal(writes.length,1)
  assert.equal(JSON.parse(writes[0].split('\n')[1])[0].answer,'Use neither. I will write a third.')
  await button('Go to question').tap()
  assert.ok(await first.evaluate(el => el === document.activeElement))
  await first.getByRole('button',{name:format.options[0]}).tap()
  assert.equal(writes.length,1)
  await first.getByRole('button',{name:'Send answer'}).tap()
  await first.getByText('Answered in chat').waitFor()
  assert.equal(writes.length,2)
  assert.equal(JSON.parse(writes[1].split('\n')[1])[0].answer,'The first version')
  assert.equal(await jump.count(),0)
  await button('Reply here').tap()
  await page.locator('#question-old textarea').fill('History is still usable')
  assert.equal(writes.length,2)
})

test('A partial terminal answer survives reload and only the remaining question is sent', async t => {
  const {page,root,a,base,open,button} = await setup(t,'chromium',false,'block')
  const writes = []
  await page.route(base+'/api/sessions/'+a.id+'/send', async route => {
    const text = route.request().postDataJSON().text
    writes.push(text)
    await route.fulfill({json:{ok:true}})
    a.say(text,'user')
  })
  ask(root,a,'group',[format,notes])
  const partial = { answer:'The first version', question:format.title,
    questionItemId:JSON.stringify(['request_user_input_async','group',0]) }
  for (let n = 0; n < 128; n++) a.say('Progress ' + n)
  a.say('<send_user_message_question_reply>\n'+JSON.stringify([partial])+'\n</send_user_message_question_reply>', 'user')
  await open(a.id)
  await page.locator('#question-group').waitFor()
  assert.equal(await page.locator('.codex-questions textarea').count(),1)
  assert.equal(await page.locator('.question-choice').count(),0)
  assert.ok((await page.locator('.msg-user').last().innerText()).includes(partial.answer))
  await page.getByLabel('Answer 2').fill('Nothing else')
  await button('Send answer').tap()
  await page.locator('.question-jump').waitFor({state:'detached'})
  await page.locator('.msg-user a').nth(1).waitFor()
  assert.equal(writes.length,1)
  assert.deepEqual(JSON.parse(writes[0].split('\n')[1]),[{answer:'Nothing else',question:notes.title,
    questionItemId:JSON.stringify(['request_user_input_async','group',1])}])
})
