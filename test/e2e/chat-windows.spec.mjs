import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setup} from './mobileFixture.mjs'

const composer = '.composer-input'
async function nextPage(page, action) {
  const opening = page.context().waitForEvent('page', {timeout: 7500})
  await action()
  const child = await opening
  child.setDefaultTimeout(7500)
  return child
}

for (const engine of ['webkit','chromium']) {
  test(engine+' · chat links leave modified clicks alone, open a real tab and preserve the original draft',async t=>{
    const {page,base,a,b,open}=await setup(t,engine,true,'block',1)
    await open(a.id)
    await page.locator(composer).fill('Stay here')
    const row=page.locator('.chat-row[href="#'+b.id+'"]')
    await row.waitFor()
    assert.match(await row.innerText(),/Second project/)
    for (const modifier of ['metaKey','ctrlKey','shiftKey','altKey','middle']) {
      const handled=await row.evaluate((a,mod)=>{
        let intercepted
        function observe(e){intercepted=e.defaultPrevented;e.preventDefault()}
        window.addEventListener('click',observe,{once:true})
        a.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,[mod]:true,button:mod==='middle'?1:0}))
        return intercepted
      },modifier)
      assert.equal(handled,false,modifier)
      assert.equal(page.url(),base+'/#'+a.id)
    }
    const arrow=page.getByRole('link',{name:'Open Second project in new tab'})
    const opacity=()=>arrow.evaluate(el=>getComputedStyle(el).opacity)
    assert.equal(await opacity(),'0')
    await row.focus()
    assert.equal(await opacity(),'1')
    await row.blur()
    assert.equal(await opacity(),'0')
    await row.hover()
    assert.equal(await opacity(),'1')
    const child=await nextPage(page,()=>arrow.click())
    await child.locator(composer).waitFor()
    assert.equal(child.url(),base+'/#'+b.id)
    assert.equal(await child.evaluate(()=>window.opener===null),true)
    assert.equal(page.url(),base+'/#'+a.id)
    assert.equal(await page.locator(composer).inputValue(),'Stay here')
    await child.close()
    await row.click()
    assert.equal(page.url(),base+'/#'+b.id)
    await page.getByRole('button',{name:'Chat actions'}).click()
    await page.getByRole('button',{name:'Rename chat'}).click()
    const rename = page.getByRole('dialog').getByRole('textbox')
    await rename.fill('Do not save this')
    await rename.press('Escape')
    await rename.waitFor({state:'detached'})
    assert.match(await row.innerText(),/Second project/)
    await row.waitFor()
  })

  for (const shortcut of [false,true]) test(engine+' · '+(shortcut?'One-click Codex':'New menu')+
    ' opens the picked agent, keeps typing through a retry, and reload never creates a second chat',async t=>{
    const {page,base,a,b,open}=await setup(t,engine,true,'block',1)
    const calls=[]
    let resume
    const gate=new Promise(resolve=>{resume=resolve})
    await page.context().route('**/api/chats',async route=>{
      const req=route.request()
      assert.equal(req.method(),'POST')
      calls.push(req.postDataJSON())
      if (calls.length===1) {
        await gate
        return route.fulfill({status:503,json:{error:'Try later'}})
      }
      return route.fulfill({json:{id:b.id,title:'Second project',agent:'codex'}})
    })
    await open(a.id)
    await page.locator(composer).fill('Original draft')
    const child=await nextPage(page,async()=>{
      if (shortcut) return page.getByRole('button',{name:'Start a Codex chat',exact:true}).click()
      await page.locator('.new-btn').click()
      await page.getByRole('menuitem',{name:/^Codex/}).click()
    })
    const draft=child.locator('.chat-start textarea')
    await draft.waitFor()
    assert.equal(await child.evaluate(()=>window.opener===null),true)
    assert.equal(await draft.evaluate(el=>el===document.activeElement),true)
    await draft.pressSequentially('Early words')
    resume()
    await child.getByRole('button',{name:'Try again'}).click()
    await child.locator(composer).waitFor()
    await child.waitForFunction(()=>document.activeElement?.classList.contains('composer-input'))
    assert.equal(await child.locator(composer).inputValue(),'Early words')
    assert.ok(child.url().endsWith('#'+b.id))
    assert.equal(calls[0].agent,'codex')
    assert.match(calls[0].requestId,/^[a-f0-9-]{36}$/)
    assert.deepEqual(calls,[calls[0],calls[0]])
    assert.equal(page.url(),base+'/#'+a.id)
    assert.equal(await page.locator(composer).inputValue(),'Original draft')
    await child.reload({waitUntil:'domcontentloaded'})
    await child.locator(composer).waitFor()
    assert.equal(await child.locator(composer).inputValue(),'Early words')
    await child.goto(base+'/?layout=desktop#new/'+randomUUID())
    await child.locator('.sidebar').waitFor()
    assert.equal(calls.length,2)
  })

  test(engine+' · phone library keeps native links and the chat menu can copy one',async t=>{
    const {page,a,open,touch}=await setup(t,engine,false,'block')
    await open('search')
    await page.locator('a.hit-row[href="#'+a.id+'"]').first().tap()
    await page.locator('.chat-column .msg-assistant').waitFor()
    await page.locator('.chat-column').waitFor()
    assert.ok(page.url().endsWith('#'+a.id))
    await touch('Chat actions')
    assert.equal(await page.getByRole('link',{name:'Open in new tab'}).count(),0)
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}))
    await touch('Copy chat link')
    assert.equal(await page.evaluate(()=>window.copied),new URL('/#'+a.id,page.url()).href)
  })
}
