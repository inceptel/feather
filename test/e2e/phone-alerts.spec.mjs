import test from 'node:test'
import assert from 'node:assert/strict'
import { setupAlerts, subscription } from './alertFixture.mjs'

test('phone alerts require a tap, send a test only to this device, and can be turned off in either layout', async t => {
  const { page, instance, button, open, base, deliveries } = await setupAlerts(t)
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  await open()
  const enable = button('Turn on for this device')
  await enable.waitFor()
  assert.equal(await page.evaluate(() => Notification.permission), 'default')
  assert.equal(instance.services.phoneAlerts.status().publicKey, null)
  await enable.tap()
  await page.getByText('On for this device').waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('permissionTap')), 'true')
  assert.equal(instance.services.phoneAlerts.status().devices.length, 1)
  assert.equal(deliveries.length, 0)
  const alerts = instance.services.phoneAlerts
  await alerts.subscribe({ ...alerts.key(), subscription: subscription('tablet'), name: 'Tablet' }, base + '/')
  await open()
  await button('Send a test').tap()
  await page.getByText('Test sent. Check your notifications.').waitFor()
  assert.deepEqual(deliveries.map(d => d.path), ['/devices/phone'])
  assert.equal(deliveries[0].encoding, 'aes128gcm')
  assert.ok(deliveries[0].size > 100)
  await button('Remove Tablet').tap()
  await page.getByText('Device removed.').waitFor()
  assert.equal(alerts.status().devices.length, 1)
  await open(true)
  await button('Turn off').click()
  await enable.waitFor()
  assert.equal(alerts.status().devices.length, 0)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('applicationKey')), null)
  assert.deepEqual(errors, [])
})

test('an iPhone browser tab explains how to open Feather as an installed app', async t => {
  const { page, instance, button, open } = await setupAlerts(t)
  await open()
  await page.evaluate(() => sessionStorage.setItem('tab', 'browser'))
  await open()
  await page.getByText(/In Safari, tap Share, then Add to Home Screen/).waitFor()
  assert.equal(await button('Turn on for this device').count(), 0)
  assert.equal(instance.services.phoneAlerts.status().publicKey, null)
})

test('ordinary opt-in cannot silently switch a subscription added while the panel was open', async t => {
  const { page, instance, button, open } = await setupAlerts(t)
  await open()
  const enable = button('Turn on for this device')
  await enable.waitFor()
  await page.evaluate(() => sessionStorage.setItem('applicationKey', '[1,2,3]'))
  await enable.tap()
  await button('Switch alerts to Feather').waitFor()
  assert.deepEqual(await page.evaluate(() => window.pushSteps), ['permission'])
  assert.equal(await page.evaluate(() => sessionStorage.getItem('applicationKey')), '[1,2,3]')
  assert.equal(instance.services.phoneAlerts.status().devices.length, 0)
})

async function older(t, engine, permission) {
  const fixture = await setupAlerts(t, engine)
  await fixture.page.addInitScript(permission => {
    sessionStorage.setItem('permission', permission)
    sessionStorage.setItem('applicationKey', '[1,2,3]')
  }, permission)
  await fixture.page.goto(fixture.base)
  await fixture.page.evaluate(async () => { await navigator.serviceWorker.ready })
  return fixture
}

for (const engine of ['chromium', 'webkit']) {
  test(engine + ' · switching after a key reset replaces only this phone on the device list', async t => {
    const { page, instance, button, open, base, deliveries } = await older(t, engine, 'granted')
    const alerts = instance.services.phoneAlerts
    for (const name of ['earlier', 'tablet']) {
      await alerts.subscribe({ ...alerts.key(), subscription: subscription(name), name }, base + '/')
    }
    await open()
    await page.getByText(/Alerts from the earlier service on this phone will stop/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.pushSteps), [])
    assert.equal(await button('Send a test').count(), 0)
    await button('Switch alerts to Feather').tap()
    await button('Send a test').waitFor()
    assert.deepEqual(await page.evaluate(() => window.pushSteps), ['unsubscribe', 'subscribe'])
    const key = await page.evaluate(() => JSON.parse(sessionStorage.getItem('applicationKey')))
    assert.ok(Buffer.from(key).toString('base64url') === alerts.status().publicKey)
    assert.deepEqual(alerts.status().devices.map(d => d.name), ['iPhone', 'tablet'])
    assert.equal(deliveries.length, 0)
  })

  test(engine + ' · denied permission hides the switch until the user returns with permission', async t => {
    const { page, instance, button, open } = await older(t, engine, 'denied')
    await open()
    const blocked = page.getByText(/Allow notifications for Feather in Settings/)
    const change = button('Switch alerts to Feather')
    await blocked.waitFor()
    assert.equal(await change.count(), 0)
    assert.equal(await page.getByText(/earlier service/).count(), 0)
    assert.equal(instance.services.phoneAlerts.status().publicKey, null)
    await page.evaluate(() => {
      sessionStorage.setItem('permission', 'granted')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await change.waitFor()
    assert.equal(await blocked.count(), 0)
    assert.deepEqual(await page.evaluate(() => window.pushSteps), [])
    await change.tap()
    await button('Send a test').waitFor()
    assert.equal(instance.services.phoneAlerts.status().devices.length, 1)
  })

  test(engine + ' · declining the prompt keeps old alerts, and a failed switch can be retried', async t => {
    const { page, instance, button, open, deliveries } = await older(t, engine, 'default')
    await open()
    await page.evaluate(() => sessionStorage.setItem('choice', 'denied'))
    const change = button('Switch alerts to Feather')
    await change.tap()
    await page.getByText(/Allow notifications for Feather in Settings/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.pushSteps), ['permission'])
    assert.equal(await page.evaluate(() => sessionStorage.getItem('applicationKey')), '[1,2,3]')
    assert.equal(instance.services.phoneAlerts.status().publicKey, null)
    await page.evaluate(() => {
      sessionStorage.setItem('permission', 'granted')
      sessionStorage.setItem('failSubscribe', '1')
      window.dispatchEvent(new Event('focus'))
    })
    await change.tap()
    await page.getByRole('alert').filter({ hasText: /Feather couldn’t start alerts. Try again/ }).waitFor()
    assert.equal(instance.services.phoneAlerts.status().devices.length, 0)
    await button('Turn on for this device').tap()
    await button('Send a test').waitFor()
    assert.equal(await page.getByRole('alert').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.pushSteps), ['permission', 'unsubscribe', 'subscribe', 'subscribe'])
    assert.equal(instance.services.phoneAlerts.status().devices.length, 1)
    assert.equal(deliveries.length, 0)
  })
}
