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

test('iPhone setup, denied permission and another service’s subscription give instructions without making changes', async t => {
  const { page, instance, button, open, deliveries } = await setupAlerts(t)
  await open()
  await page.evaluate(() => sessionStorage.setItem('tab', 'browser'))
  await open()
  await page.getByText(/In Safari, tap Share, then Add to Home Screen/).waitFor()
  assert.equal(await button('Turn on for this device').count(), 0)
  await page.evaluate(() => {
    sessionStorage.setItem('tab', 'standalone')
    sessionStorage.setItem('permission', 'denied')
  })
  await open()
  await page.getByText(/Allow notifications for Feather in Settings/).waitFor()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    sessionStorage.setItem('permission', 'granted')
    sessionStorage.setItem('applicationKey', '[1,2,3]')
  })
  await open()
  await page.getByText(/older subscription/).waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('applicationKey')), '[1,2,3]')
  assert.equal(instance.services.phoneAlerts.status().publicKey, null)
  assert.equal(deliveries.length, 0)
})
