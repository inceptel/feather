import { installedApp } from './navigation'
import { appUrl } from './path'
import { post, req } from './request'

export type Device = { id: string; name: string; addedAt: number }
export type AlertSettings = { publicKey: string | null; devices: Device[]; readOnly: boolean }
export type LocalDevice = { id: string; subscription: PushSubscription }

const route = '/api/phone-alerts'
export const settings = () => req<AlertSettings>(route, { cache: 'no-store' })
export const sendTest = (id: string) => post<AlertSettings>(route + '/test', { id })
export const removeDevice = (id: string) => post<AlertSettings>(route + '/unsubscribe', { id })

function appleMobile() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

export function unavailable() {
  if (!window.isSecureContext) return 'Open Feather over HTTPS to use phone alerts.'
  if (appleMobile() && !installedApp()) {
    return 'In Safari, tap Share, then Add to Home Screen. Open Feather from its Home Screen icon and return to Phone alerts.'
  }
  if (!navigator.serviceWorker || !window.PushManager || !window.Notification || !Notification.requestPermission) {
    return 'This browser can’t receive push notifications. Try a current browser outside private browsing.'
  }
  if (Notification.permission === 'denied') {
    return appleMobile() ? 'Allow notifications for Feather in Settings, then return to Feather.'
      : 'Notifications are blocked. Allow them for Feather in your browser’s site settings, then return to Feather.'
  }
  return ''
}

function deviceName() {
  if (/iPhone/.test(navigator.userAgent)) return 'iPhone'
  if (appleMobile()) return 'iPad'
  if (/Android/.test(navigator.userAgent)) return 'Android'
  if (/Edg\//.test(navigator.userAgent)) return 'Edge'
  if (/Firefox\//.test(navigator.userAgent)) return 'Firefox'
  if (/Chrome\//.test(navigator.userAgent)) return 'Chrome'
  if (/Safari\//.test(navigator.userAgent)) return 'Safari'
  return 'Browser'
}

function decode(key: string) {
  return Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
}

export function compatible(subscription: PushSubscription, key: string | null) {
  const previous = subscription.options?.applicationServerKey
  if (!previous || !key) return false
  const expected = decode(key)
  return expected.length === previous.byteLength && new Uint8Array(previous).every((b, i) => b === expected[i])
}

async function identify(subscription: PushSubscription): Promise<LocalDevice> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(subscription.endpoint))
  const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  return { id, subscription }
}

export async function localDevice() {
  if (!window.isSecureContext || !navigator.serviceWorker || !window.PushManager) return
  const reg = await navigator.serviceWorker.getRegistration(appUrl('/'))
  const sub = await reg?.pushManager?.getSubscription()
  if (sub) return identify(sub)
}

async function worker() {
  await navigator.serviceWorker.register(appUrl('/sw.js'), { scope: appUrl('/'), updateViaCache: 'none' })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Feather is still installing. Try again in a moment.')), 12_000)
    })])
  } finally { clearTimeout(timer) }
}

export async function turnOn(state: AlertSettings, replace?: LocalDevice) {
  // iOS requires the permission prompt to follow the tap directly.
  if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
    throw new Error(unavailable() || 'Choose Allow to turn on alerts.')
  }
  const [{ publicKey }, reg] = await Promise.all([post<{ publicKey: string }>(route + '/key'), worker()])
  const existing = await reg.pushManager.getSubscription()
  // A normal opt-in must never replace a different service, even if the
  // subscription or the server key changed while this panel was open.
  const switching = existing && !compatible(existing, publicKey)
  if (switching && existing.endpoint !== replace?.subscription.endpoint) {
    throw new Error('Alerts changed on this device. Check the settings below and try again.')
  }
  if (existing) {
    await existing.unsubscribe()
    // A key reset can leave this device on Feather's list under its old endpoint.
    if (switching && replace && state.devices.some(d => d.id === replace.id)) await removeDevice(replace.id)
  }
  let subscription: PushSubscription
  try {
    subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decode(publicKey) })
  } catch {
    throw new Error(switching ? 'The earlier alerts stopped. Feather couldn’t start alerts. Try again.'
      : 'Feather couldn’t start alerts on this device. Try again.')
  }
  const data = await post<AlertSettings>(route + '/subscribe', {
    publicKey, subscription: subscription.toJSON(), name: deviceName(), scope: appUrl('/'),
  })
  return { data, device: await identify(subscription) }
}
