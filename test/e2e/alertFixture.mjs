import { createECDH, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createFeatherServer } from '../../server/index.js'
import { createWebPush } from '../../server/core/web-push.js'

export function subscription(name) {
  return {
    endpoint: 'https://push.example.org/devices/' + name,
    keys: { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  }
}

export async function setupAlerts(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-'))
  const deliveries = []
  const webPush = createWebPush({
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    post(url, options, done) {
      return Object.assign(new EventEmitter(), { end(body) {
        deliveries.push({ path: url.pathname, encoding: options.headers['Content-Encoding'], size: body.length })
        done({ statusCode: 201, resume() {} })
      } })
    },
  })
  const instance = createFeatherServer({ HOME: root, FEATHER_STATE_DIR: path.join(root, 'state'), FEATHER_LLM_GATEWAYS: '[]' }, { webPush })
  t.after(() => { instance.close(); fs.rmSync(root, { recursive: true, force: true }) })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + instance.server.address().port
  const browser = await createRequire(import.meta.url)(process.env.FEATHER_PLAYWRIGHT || 'playwright').chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(13_000)
  // Use the real registration and replace only the browser's push service
  // and permission dialog. A second page load can restore the same device.
  await page.addInitScript(sub => {
    const get = name => sessionStorage.getItem(name)
    const set = (name, value) => sessionStorage.setItem(name, value)
    Object.defineProperty(window, 'Notification', { value: {
      get permission() { return get('permission') || 'default' },
      async requestPermission() {
        set('permissionTap', String(navigator.userActivation.isActive))
        set('permission', 'granted')
        return 'granted'
      },
    } })
    function active() {
      const current = get('applicationKey')
      return current ? {
        ...sub,
        options: { applicationServerKey: Uint8Array.from(JSON.parse(current)).buffer },
        async unsubscribe() { sessionStorage.removeItem('applicationKey'); return true },
        toJSON() { return sub },
      } : null
    }
    PushManager.prototype.subscribe = async options => {
      if (!options.userVisibleOnly || !options.applicationServerKey) throw new Error('Bad subscription')
      set('applicationKey', JSON.stringify([...options.applicationServerKey]))
      return active()
    }
    PushManager.prototype.getSubscription = async () => active()
    Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' })
    Object.defineProperty(navigator, 'standalone', { value: get('tab') !== 'browser' })
  }, subscription('phone'))
  const button = name => page.getByRole('button', { name, exact: true })
  const open = async (desktop = false) => {
    if (desktop) await page.setViewportSize({ width: 1280, height: 860 })
    const url = base + (desktop ? '/?layout=desktop#inbox' : '/?layout=mobile#more')
    if (page.url() === url) await page.reload({ waitUntil: 'domcontentloaded' })
    else await page.goto(url, { waitUntil: 'domcontentloaded' })
    if (desktop) await button('Settings').click()
    await button('Phone alerts').click()
    await page.getByRole('dialog', { name: 'Phone alerts' }).waitFor()
  }
  return { page, instance, button, open, base, deliveries }
}
