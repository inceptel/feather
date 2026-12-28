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

  test(engine + ' · the last reply and message box fit after returning from the computer layout', async t => {
    const { page, base, a, b, touch } = await setup(t, engine, false, 'block')
    const ios = engine === 'webkit'
    const initial = ios ? [402, 874, 62, 34, 57] : [412, 915, 24, 0, 0]
    for (const chat of [a, b]) {
      chat.say('Details from the walk.\n\n'.repeat(30), 'user')
      chat.say('Last note for ' + chat.id)
    }
    await page.setViewportSize({ width: initial[0], height: initial[1] - initial[4] })
    await page.addInitScript(({ ios, initial: [, height, top, bottom] }) => {
      if (ios) {
        Object.defineProperty(navigator, 'standalone', { value: true })
        Object.defineProperty(screen, 'height', { value: height, configurable: true })
      } else Object.defineProperty(navigator, 'userAgent', { value: 'Android Mobile' })
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.id = 'insets'
        style.textContent = ':root { --safe-top: ' + top + 'px } .phone { --bottom: ' + bottom + 'px }'
        document.head.append(style)
      })
    }, { ios, initial })
    await page.goto(base + '/?layout=desktop#' + a.id, { waitUntil: 'domcontentloaded' })
    await page.locator('.main-pane .composer-input:enabled').waitFor()
    await touch('Menu')
    await page.getByRole('link', { name: 'Phone layout' }).tap()

    async function check([width, height, top, bottom, short]) {
      const label = width + '×' + height + ', viewport ' + (height - short)
      const bounds = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect()
        const box = rect('.composer-row')
        const pane = rect('.msg-wrap > .scroll-body')
        return [innerWidth, innerHeight, rect('#root').bottom, rect('.conversation-head').top,
          box.bottom, pane.top >= rect('.conversation-head').bottom && pane.bottom < box.top]
      })
      assert.deepEqual(bounds, [width, height - short, height, top, height - (bottom ? 23 : 10), true], label)
    }
    for (const [chat, next] of [[a, b], [b, a], [a]]) {
      await page.getByText('Last note for ' + chat.id).waitFor()
      await page.waitForFunction(() => {
        const pane = document.querySelector('.msg-wrap > .scroll-body')
        return pane.scrollHeight > pane.clientHeight && pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2
      })
      await check(initial)
      const note = await page.locator('.chat-column > :last-child').boundingBox()
      const box = await page.locator('.composer-row').boundingBox()
      assert.ok(note.y >= initial[2] && note.y + note.height < box.y, 'last reply clears the box')
      if (next) {
        await touch('Chats')
        await page.locator('.hit-row[href="#' + next.id + '"]').tap()
      }
    }
    if (!ios) return assert.equal(await page.evaluate(() => 'standalone' in navigator), false)

    // Width, screen height, top and bottom insets. Resize the same open chat.
    const sizes = [
      [375, 667, 20, 0], [375, 812, 50, 34], [393, 852, 59, 34],
      [402, 874, 62, 34], [430, 932, 59, 34], [440, 956, 62, 34],
    ]
    const cases = sizes.flatMap(size => [[...size, 0], [...size, size[2]]])
    // Turn sideways, then return to portrait with a rounded status bar measurement.
    cases.push([956, 440, 0, 21, 0], [440, 956, 61.5, 34, 62])
    for (const size of cases) {
      const [width, height, , , short] = size
      await page.setViewportSize({ width, height: height - short })
      await page.evaluate(([, height, top, bottom]) => {
        Object.defineProperty(screen, 'height', { value: height, configurable: true })
        document.getElementById('insets').textContent =
          ':root { --safe-top: ' + top + 'px } .phone { --bottom: ' + bottom + 'px }'
        window.dispatchEvent(new Event('resize'))
      }, size)
      await check(size)
    }
  })
}
