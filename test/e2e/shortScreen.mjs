import assert from 'node:assert/strict'

// Playwright has no standalone mode. Activate the shipped media rule and
// emulate a 100vh document taller than the area where iOS can paint.
// Leave the body, fixed elements and actual layout viewport to the browser.
export async function installedScreen(page, height = 874, top = 62, bottom = 34) {
  await page.waitForLoadState('load') // The rule is in a stylesheet that can still be on its way.
  const restore = await page.evaluateHandle(() => {
    const media = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules))
      .find(rule => rule instanceof CSSMediaRule && rule.conditionText.includes('standalone') && rule.conditionText.includes('fullscreen'))
    const html = Array.from(media.cssRules).find(rule => rule.selectorText === 'html')
    if (html.style.height !== '100vh') throw new Error('Expected the installed document to request the full display')
    const original = media.media.mediaText
    media.media.mediaText = 'all'
    html.style.height = 'var(--display-height)'
    const style = document.head.appendChild(document.createElement('style'))
    style.id = 'insets'
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
    return () => {
      media.media.mediaText = original
      html.style.height = '100vh'
      style.remove()
      delete navigator.standalone
      delete screen.height
    }
  })
  await display(page, height, top, bottom)
  return () => restore.evaluate(undo => undo())
}

export async function display(page, height, top, bottom) {
  await page.evaluate(([height, top, bottom]) => {
    Object.defineProperty(screen, 'height', { value: height, configurable: true })
    document.getElementById('insets').textContent =
      ':root { --display-height: ' + height + 'px; --safe-top: ' + top + 'px } .phone { --bottom: ' + bottom + 'px }'
    window.dispatchEvent(new Event('resize'))
  }, [height, top, bottom])
}

export async function shortScreen(page) {
  await page.setViewportSize({ width: 402, height: 817 })
  const restore = await installedScreen(page)
  const bounds = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.cssText = 'position:fixed;inset:0'
    const bottom = probe.getBoundingClientRect().bottom
    probe.remove()
    return [document.documentElement.offsetHeight, innerHeight, bottom, document.body.clientHeight, document.getElementById('root').clientHeight]
  })
  assert.deepEqual(bounds, [874, 817, 817, 817, 817])
  return restore
}

export async function edges(page, selector) {
  const panel = page.locator(selector)
  await panel.waitFor()
  const bounds = await panel.evaluate(async el => {
    await Promise.all(el.getAnimations().map(anim => anim.finished))
    const { top, bottom } = el.getBoundingClientRect()
    return [top, bottom]
  })
  assert.ok(bounds[1] <= page.viewportSize().height, selector + ' extends below the layout viewport')
  return bounds.map(Math.round)
}
