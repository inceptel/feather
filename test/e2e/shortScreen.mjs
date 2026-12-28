import assert from 'node:assert/strict'

// Standalone iOS can size the body to the full screen but give fixed elements
// a shorter viewport. Overriding innerHeight alone can't reproduce that.
export async function shortScreen(page, installed = false) {
  await page.setViewportSize({ width: 390, height: 787 })
  const style = await page.addStyleTag({ content: `
    ${installed ? '' : 'html, body { height: 844px !important; }'}
    :root { --safe-top: 59px; }
    .phone { --bottom: 34px; }
  ` })
  if (installed) await page.evaluate(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
    Object.defineProperty(screen, 'height', { value: 844 })
    window.dispatchEvent(new Event('resize'))
  })
  const bounds = await page.evaluate(() => {
    const probe = document.createElement('i')
    probe.style.cssText = 'position:fixed;inset:0'
    document.documentElement.append(probe)
    const bottom = probe.getBoundingClientRect().bottom
    probe.remove()
    return [innerHeight, bottom, document.body.clientHeight, document.getElementById('root').clientHeight]
  })
  assert.deepEqual(bounds, [787, 787, 844, 844])
  return () => style.evaluate(el => el.remove())
}

export async function edges(page, selector) {
  const panel = page.locator(selector)
  await panel.waitFor()
  return panel.evaluate(async el => {
    await Promise.all(el.getAnimations().map(anim => anim.finished))
    const { top, bottom } = el.getBoundingClientRect()
    return [Math.round(top), Math.round(bottom)]
  })
}
