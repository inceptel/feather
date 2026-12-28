import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'
import { edges, shortScreen } from './shortScreen.mjs'

async function viewer(t, engine, desktop = false) {
  const ui = await setup(t, engine, desktop)
  // Eight seconds of a single color, VP8, no audio or network dependency.
  fs.copyFileSync(new URL('./solid.webm', import.meta.url), path.join(ui.root,'cut.webm'))
  ui.a.say('[Film]('+ui.root+'/cut.webm) and [Script]('+ui.root+'/book.pdf)')
  ui.a.say('Here is another copy. [Attached file: '+ui.root+'/book.pdf] (book.pdf)', 'user')
  const link = name => ui.page.getByRole('link',{name,exact:true}).first()
  return { ...ui, link }
}

// Keep the controls awake while a busy runner rotates the display.
// PDF.js and the layout still need the browser's real animation frames.
async function holdToolbar(page) {
  const frames = await page.evaluateHandle(() => ({ requestAnimationFrame, cancelAnimationFrame }))
  const now = new Date()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(new Date(now.getTime() + 60_000))
  await frames.evaluate(f => { Object.assign(window, f) })
  await frames.dispose()
}

async function covers(page, selector) {
  await page.waitForFunction(sel => {
    const rect = document.querySelector(sel)?.getBoundingClientRect()
    return rect && Math.abs(rect.x)<1 && Math.abs(rect.y)<1 &&
      Math.abs(rect.width-innerWidth)<2 && Math.abs(rect.height-innerHeight)<2
  },selector)
}

async function atPage(page, value) {
  // Check the page actually being displayed, not only the number in the box.
  await page.waitForFunction(n => {
    const area = document.querySelector('.pdf-scroll')
    const row = document.querySelector('[data-pdf-page="'+n+'"]')
    return row?.querySelector('canvas') && +document.querySelector('.pdf-controls input').value===n &&
      Math.abs(row.getBoundingClientRect().top - area.getBoundingClientRect().top)<3
  },value)
}

for (const engine of ['webkit','chromium']) {
  test(engine + ' · PDF uses every edge and stays on the same page across rotation, zoom and exit',async t => {
    const {page,a,open,link,touch,button} = await viewer(t,engine)
    if (engine==='webkit') await page.addInitScript(() => {
      if (window !== top) return // the reader's page only, not Today beside it
      for (const prop of ['fullscreenEnabled','webkitFullscreenEnabled']) {
        Object.defineProperty(Document.prototype,prop,{get:()=>false})
      }
    })
    // Fullscreen Chrome rejects window resizing. Rotate its emulated display.
    const device = engine === 'chromium' ? await page.context().newCDPSession(page) : null
    const rotate = (width,height) => device
      ? device.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1})
      : page.setViewportSize({width,height})
    await open(a.id)
    await link('Script').tap()
    await atPage(page,1)
    for (let n=0;n<3;n++) await touch('Next page')
    await atPage(page,4)
    const address = page.url()
    const history = await page.evaluate(()=>window.history.length)
    await holdToolbar(page)
    await touch('Full screen')
    await covers(page,'.pdf-scroll')
    if (engine==='webkit') {
      const restore = await shortScreen(page)
      assert.deepEqual(await edges(page,'.pdf-scroll'), [0,817])
      await restore()
    }
    if (engine==='chromium') await page.waitForFunction(()=>document.fullscreenElement?.classList.contains('reader'))
    else assert.ok(!await page.evaluate(()=>!!document.fullscreenElement))
    assert.ok(!await button('Close tab').isVisible())
    assert.ok(!await page.locator('.reader .crumb').isVisible())
    await page.touchscreen.tap(155,350)
    await page.locator('.viewer-quiet').waitFor()
    await rotate(932,430)
    await covers(page,'.pdf-scroll')
    await atPage(page,4)
    await page.touchscreen.tap(550,210)
    await page.locator('.viewer-full:not(.viewer-quiet)').waitFor()
    await touch('Zoom in')
    await atPage(page,4)
    await rotate(368,800)
    await atPage(page,4)
    assert.equal(await button('Fit to width').innerText(),'150%')
    await touch('Exit full screen')
    await button('Close tab').waitFor()
    await atPage(page,4)
    assert.equal(await button('Fit to width').innerText(),'150%')
    assert.equal(page.url(),address)
    assert.equal(await page.evaluate(()=>window.history.length),history)
    await touch('Full screen')
    await covers(page,'.pdf-scroll')
    if (engine==='chromium') {
      await page.waitForFunction(()=>!!document.fullscreenElement)
      await page.evaluate(()=>document.exitFullscreen())
    } else await page.keyboard.press('Escape')
    await button('Full screen').waitFor()
    await page.locator('.reader .crumb').waitFor()
    await atPage(page,4)
  })

  test(engine + ' · blocked fullscreen still expands a real playing movie, supports Fill, Fit and Done', async t => {
    const {page,a,link,touch,open} = await viewer(t,engine)
    await page.addInitScript(() => {
      if (window !== top) return // the reader's page only, not Today beside it
      Object.defineProperty(HTMLVideoElement.prototype,'webkitEnterFullscreen',{value:undefined})
      Object.defineProperty(Document.prototype,'fullscreenEnabled',{get:()=>true})
      Object.defineProperty(Element.prototype,'requestFullscreen',{value:()=>Promise.reject(new DOMException('Refused','NotAllowedError'))})
    })
    await open(a.id)
    await link('Film').tap()
    const video = page.locator('video')
    await page.waitForFunction(()=>document.querySelector('video')?.readyState>0)
    await video.evaluate(async el=>{el.muted=true;el.loop=true;await el.play()})
    const start = await video.evaluate(el=>el.currentTime)
    const original = await video.elementHandle()
    await holdToolbar(page)
    await touch('Full screen')
    await covers(page,'.reader video')
    const restore = await shortScreen(page)
    assert.deepEqual(await edges(page,'.reader video'), [0,817])
    await restore()
    await page.setViewportSize({width:900,height:410})
    await covers(page,'.reader video')
    assert.equal(await video.evaluate(el=>getComputedStyle(el).objectFit),'contain')
    await touch('Fill screen (crop edges)')
    assert.equal(await video.evaluate(el=>getComputedStyle(el).objectFit),'cover')
    await touch('Fit whole movie')
    assert.equal(await video.evaluate(el=>getComputedStyle(el).objectFit),'contain')
    await touch('Exit full screen')
    assert.ok(await original.evaluate(el=>el.isConnected && !el.paused))
    await page.waitForFunction(t=>document.querySelector('video')?.currentTime>t,start)
    await touch('Back to Story plan for autumn')
    await touch('Chat actions')
    assert.equal(await page.locator('.tab-child').count(),1)
  })
}

test('A native WebKit video handoff uses the tap and the system Done event restores the reader', async t => {
  const {page,a,link,touch,open,button} = await viewer(t,'webkit')
  // Playwright's Linux WebKit has no iPhone system player. Exercise its event contract.
  await page.addInitScript(() => {
    if (window !== top) return
    Object.defineProperty(HTMLVideoElement.prototype,'webkitSupportsFullscreen',{get:()=>true})
    Object.defineProperty(HTMLVideoElement.prototype,'webkitEnterFullscreen',{value:function() {
      this.dataset.entered = navigator.userActivation.isActive ? 'tap' : 'late'
    }})
  })
  await open(a.id)
  await link('Film').tap()
  await page.locator('video').waitFor()
  await touch('Full screen')
  assert.equal(await page.locator('video').getAttribute('data-entered'),'tap')
  await page.locator('video').evaluate(v=>v.dispatchEvent(new Event('webkitendfullscreen')))
  await button('Close tab').waitFor()
  await button('Full screen').waitFor()
})

test('Closing an expanded report by following a link leaves a usable child tab',async t => {
  const {page,a,open,link,touch,button} = await viewer(t,'chromium')
  await open(a.id)
  await link('report').tap()
  await page.frameLocator('iframe.reading-frame').getByText('Details').waitFor()
  await touch('Full screen')
  await covers(page,'.reading-frame')
  await page.frameLocator('iframe.reading-frame').getByText('Details').tap()
  await page.locator('.document h1').waitFor()
  await page.waitForFunction(()=>!document.fullscreenElement)
  await touch('Back to report')
  await touch('Back to Story plan for autumn')
  await touch('Chat actions')
  assert.deepEqual(await page.locator('.tab-child').evaluateAll(rows=>rows.map(r=>+r.dataset.level)),[0,1])
})

test('Desktop file and attachment previews expand without closing on the first Escape',async t => {
  const {page,a,link,open,button} = await viewer(t,'chromium',true)
  await open(a.id)
  for (const target of ['Film','Script','attachment']) {
    const attachment = target==='attachment'
    if (attachment) await page.locator('[data-attachment]').filter({hasText:'book.pdf'}).first().click()
    else await link(target).click()
    const file = target==='Film' ? 'video' : 'iframe'
    await button('Full screen').click()
    await page.waitForFunction(()=>!!document.fullscreenElement)
    await covers(page,'.viewer-full '+file)
    await page.keyboard.press('Escape')
    await button('Full screen').waitFor()
    await page.waitForFunction(()=>!document.fullscreenElement)
    await button(attachment ? 'Close PDF' : 'Close file preview').click()
    await page.locator('.viewer-toggle').first().waitFor({state:'detached'})
  }
})
