import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

for (const engine of ['webkit','chromium']) {
  test(engine+' phone revisits missed joins, keeps new typing and undoes one batch at a time',async t=>{
    const {a,page,open,button}=await setup(t,engine,false,'block',0,true)
    const input=page.locator('.composer-input')
    // Tap once. Refocusing between chunks would hide a lost caret on a phone.
    const type=text=>page.keyboard.type(text,{delay:50})
    const undo=button('Undo AI correction')
    let pending
    const matches=req=>req.url().endsWith('/feather-typing/check') &&
      !!pending && req.postDataJSON().draft.endsWith(pending.end)
    await page.route('**/feather-typing/available',r=>r.fulfill({json:{enabled:true}}))
    await page.route('**/feather-typing/check',async r=>{
      const edits=matches(r.request()) ? await pending.promise : []
      await r.fulfill({json:{edits}})
    })
    await open(a.id)
    await button('Turn off AI autocorrect').waitFor()
    await page.locator('.composer input[type=file]').setInputFiles({
      name:'picture.svg',mimeType:'image/svg+xml',
      buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><circle cx="4" cy="3" r="2"/></svg>'),
    })
    const picture=page.locator('.attach-thumb[alt="picture.svg"]')
    await picture.waitFor()
    const snapshot=()=>picture.evaluate(img=>[img.src,img.naturalWidth,img.naturalHeight])
    await picture.evaluate(img=>img.decode())
    const original=await snapshot()
    assert.ok(original[0].startsWith('blob:') && original[1]>0 && original[2]>0)
    await input.tap()

    async function expectDraft(text) {
      assert.equal(await input.inputValue(),text)
      assert.deepEqual(await input.evaluate((el,id)=>[document.activeElement===el,el.selectionStart,
        el.selectionEnd,localStorage.getItem('feather3-draft-'+id)],a.id),[true,text.length,text.length,text])
      assert.deepEqual(await snapshot(),original)
    }

    // Let checks of shorter prefixes return empty. Hold the selected reply across more keystrokes.
    async function batch(keys,during,edits,expected) {
      pending={end:keys.trimEnd().split(' ').at(-1),...Promise.withResolvers()}
      try {
        const [request]=await Promise.all([page.waitForRequest(matches),type(keys)])
        assert.doesNotMatch(request.postData(),/picture\.svg|blob:/)
        await type(during.slice(0,-3))
      } finally { pending.resolve(edits) }
      await type(during.slice(-3))
      await page.locator('.typing-toggle .checking').waitFor({state:'hidden'})
      await expectDraft(expected)
    }

    const raw='Let me see ifnfhisnautocoreect isbwrewllt working '
    const fixed='Let me see if this autocorrect is really working '
    const middle='it doesnt seem to be...? '
    const question='Hownling shiuldninesit? '
    const tail='Infuess itnmade one change...?! I am st'
    const guess=[['Infuess','I guess'],['itnmade','it made']]
    await batch(raw+'itndissnt seem ','to be...? Hownling shiu',[['itndissnt','it doesnt']],
      raw+middle+'Hownling shiu')
    await batch('ldninesit?',' Infuess itnmade o',[
      ['ifnfhisnautocoreect','if this autocorrect'],['isbwrewllt','is really'],['Hownling','How long'],
    ],fixed+middle+'How long shiuldninesit? Infuess itnmade o')
    const prior=fixed+middle+'How long shiuldninesit? '+tail
    await batch('ne change...?!',' I am st',[['shiuldninesit','should I wait'],...guess],
      fixed+middle+'How long should I wait? I guess it made one change...?! I am st')
    await undo.tap()
    await expectDraft(prior)
    await batch('illvtyping ','this reply',[...guess,['stillvtyping','still typing']],prior+'ill typing this reply')
    const suffix='illvtyping this reply'
    for (const before of [prior,raw+middle+question+tail,raw+'itndissnt seem to be...? '+question+tail]) {
      await undo.tap()
      await expectDraft(before+suffix)
    }
    assert.equal(await undo.count(),0)
    const restored=raw+'itndissnt seem to be...? '+question+tail+suffix
    await batch(' on mybphone ','today',[
      ['ifnfhisnautocoreect','if this autocorrect'],['isbwrewllt','is really'],['itndissnt','it doesnt'],
      ['Hownling','How long'],['shiuldninesit','should I wait'],...guess,['mybphone','my phone'],
    ],restored+' on my phone today')
  })
  test(engine+' phone waits for the first useful word, shows activity and keeps controls in place',async t=>{
    const {a,page,open,button}=await setup(t,engine,false,'block',0,true)
    await page.setViewportSize({width:320,height:680})
    const input=page.locator('.composer-input')
    const response=Promise.withResolvers()
    await page.route('**/feather-typing/available',r=>r.fulfill({json:{enabled:true}}))
    await page.route('**/feather-typing/check',async r=>{
      await response.promise
      await r.fulfill({json:{edits:[]}})
    })
    await open(a.id)
    const toggle=button('Turn off AI autocorrect')
    await toggle.waitFor()
    await input.tap()
    const bounds=()=>page.locator('.composer-row').evaluate(row=>{
      const buttons=[...row.querySelectorAll('button')].map(b=>b.getBoundingClientRect()).filter(b=>b.width)
      const outer=row.getBoundingClientRect()
      return {
        left:outer.left,right:outer.right,
        send:buttons.at(-1).x,
        outside:buttons.some(b=>b.left<outer.left || b.right>outer.right || b.width<44 || b.height<44),
        overlap:buttons.some((b,i)=>buttons.slice(i+1).some(c=>b.left<c.right && c.left<b.right && b.top<c.bottom && c.top<b.bottom)),
      }
    })
    const before=await bounds()
    try {
      const [req]=await Promise.all([
        page.waitForRequest(r=>r.url().endsWith('/feather-typing/check')),
        page.keyboard.type('Let me see ifnfhisnautocoreect isbwre',{delay:24}),
      ])
      assert.equal(req.postDataJSON().draft,'Let me see ifnfhisnautocoreect')
      assert.equal((await toggle.innerText()).trim(),'Checking…')
      const now=await bounds()
      assert.equal(now.outside,false,JSON.stringify(now))
      assert.equal(now.overlap,false,JSON.stringify(now))
      assert.deepEqual(now,before)
    } finally { response.resolve() }
    await page.locator('.typing-toggle .checking').waitFor({state:'hidden'})
    assert.equal(await input.inputValue(),'Let me see ifnfhisnautocoreect isbwre')
  })
}
