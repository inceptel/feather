import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './mobileFixture.mjs'

for (const engine of ['webkit','chromium']) {
  test(engine + ' · an installed phone uses the full screen except while typing above the keyboard',async t=>{
    const { page, open, a } = await setup(t,engine,false,'block')
    await page.setViewportSize({width:390,height:844})
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'standalone',{value:true})
      const vv = window.visualViewport
      window.simulate = (height, offsetTop) => {
        Object.defineProperties(vv,{
          height:{value:height,configurable:true},
          offsetTop:{value:offsetTop,configurable:true},
        })
        vv.dispatchEvent(new Event('resize'))
      }
      window.simulate(785,0)
    })
    await open()
    const dock = page.locator('.phone-dock')
    await dock.waitFor()
    const bounds = () => page.locator('#root').evaluate(el=>{
      const {top,height}=el.getBoundingClientRect()
      return [top,height]
    })
    assert.deepEqual(await bounds(),[0,844])
    // A window with less space available (e.g. browser controls) must still fit the dock.
    const short = await page.addStyleTag({content:'body { height: 755px !important; }'})
    assert.deepEqual(await bounds(),[0,755])
    assert.equal(await dock.evaluate(el=>el.getBoundingClientRect().bottom),755)
    await short.evaluate(el=>el.remove())
    // Some standalone windows report the same short inner height as the visual viewport.
    await page.evaluate(()=>{
      Object.defineProperty(window,'innerHeight',{value:785,configurable:true})
      window.dispatchEvent(new Event('resize'))
    })
    assert.deepEqual(await bounds(),[0,844])
    assert.equal(await dock.evaluate(el=>el.getBoundingClientRect().bottom),844)
    await page.evaluate(()=>window.simulate(785,59))
    const search=page.getByLabel('Search chats and messages')
    await search.focus()
    assert.deepEqual(await bounds(),[0,844])
    assert.equal(await dock.evaluate(el=>el.getBoundingClientRect().bottom),844)
    await page.evaluate(()=>window.simulate(492,32))
    assert.deepEqual(await bounds(),[32,492])
    assert.equal(await dock.isVisible(),false)
    await search.blur()
    assert.deepEqual(await bounds(),[0,844])
    assert.equal(await dock.isVisible(),true)
    await page.evaluate(()=>window.simulate(785,59))
    await page.locator('.hit-row[href="#'+a.id+'"]').tap()
    const input=page.locator('.composer-input:enabled')
    await input.fill('Keep this line')
    await page.evaluate(()=>window.simulate(460,12))
    assert.deepEqual(await bounds(),[12,460])
    await page.waitForFunction(()=>document.querySelector('.composer').getBoundingClientRect().bottom<=472)
    await page.evaluate(()=>window.simulate(785,59))
    assert.deepEqual(await bounds(),[0,844])
    assert.equal(await input.inputValue(),'Keep this line')
  })
}
