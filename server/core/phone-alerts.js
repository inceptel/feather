import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'
import { createJsonState, isRecord } from '../state.js'
import { createWebPush, generatePushKeys } from './web-push.js'
import { chatAlert, HOUR, pendingChat, pushPayload, SETTLE } from './phone-alert-rules.js'

const MAX_DEVICES = 8
const MAX_HOUR = 12

// Never surface JSON parse errors (which can include parts of a subscription)
// through the HTTP error handler. Keep backups just as private as the original.
function store(config, name, defaultValue, validate) {
  const file = path.join(config.stateDir, 'phone-alerts-' + name + '.json')
  const state = createJsonState({ file, defaultValue, validate, mode: 0o600 })
  function access(operation) {
    try {
      for (const target of [file, state.backupFile]) {
        const stat = fs.lstatSync(target, { throwIfNoEntry: false })
        if (!stat) continue
        if (!stat.isFile()) throw new Error('Expected file')
        if ((stat.mode & 0o777) !== 0o600 && !config.readOnly) fs.chmodSync(target, 0o600)
      }
      return operation()
    } catch (err) {
      if (err.status) throw err
      throw httpError(500, 'Could not access phone alert ' + name + '. Check the Feather state directory.')
    }
  }
  return {
    read: () => access(state.read),
    update: fn => access(() => state.update(fn)),
  }
}

function appBase(config, req) {
  const origin = config.publicOrigin || req.get('origin') || req.protocol + '://' + req.get('host')
  const url = URL.parse(origin)
  const scope = req.body?.scope || '/'
  const local = url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (!url || url.username || url.password || url.search || url.hash
      || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
      || typeof scope !== 'string' || scope.length > 512 || !/^\/(?:[\w.%~-]+\/)*$/.test(scope)
      || new URL(scope, url).pathname !== scope) throw httpError(400, 'Invalid Feather address.')
  if (url.pathname === '/') url.pathname = scope
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

export function createPhoneAlerts({ config, inbox, chats, chatsState, webPush = createWebPush(), now = Date.now }) {
  const keys = store(config, 'keys', null, k => typeof k?.privateKey === 'string' && typeof k.publicKey === 'string')
  const devices = store(config, 'devices', [], rows => Array.isArray(rows) && rows.every(d =>
    typeof d?.id === 'string' && typeof d.name === 'string' && typeof d.base === 'string' && Number.isFinite(d.addedAt)))
  const sent = store(config, 'sent', {}, isRecord)
  const checked = new Map()
  const pending = new Map()
  let started = false, closed = false, running = false, timer

  function status() {
    return {
      readOnly: !!config.readOnly, publicKey: keys.read()?.publicKey || null,
      devices: devices.read().map(({ id, name, addedAt }) => ({ id, name, addedAt })),
    }
  }

  function key() {
    const { publicKey } = keys.update(current => current || generatePushKeys())
    return { publicKey }
  }

  async function subscribe({ subscription, publicKey, name } = {}, base) {
    if (!publicKey || keys.read()?.publicKey !== publicKey) throw httpError(409, 'Reopen Phone alerts to get the current key.')
    const validated = await webPush.validate(subscription)
    const id = createHash('sha256').update(validated.endpoint).digest('hex')
    const label = String(name || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 60) || 'Browser'
    devices.update(rows => {
      const existing = rows.find(row => row.id === id)
      if (!existing && rows.length >= MAX_DEVICES) throw httpError(409, 'Remove a device before adding another.')
      const device = { ...validated, id, name: label, addedAt: existing?.addedAt ?? now(), base }
      return [device, ...rows.filter(row => row.id !== id)]
    })
    schedule()
    return status()
  }

  function remove(id) {
    if (typeof id !== 'string') throw httpError(400, 'Choose a device.')
    devices.update(rows => rows.filter(row => row.id !== id))
    pending.get(id)?.abort()
    schedule()
    return status()
  }

  async function deliver(device, note) {
    const { id } = device
    if (closed || config.readOnly || pending.has(id)) return false
    const controller = new AbortController()
    pending.set(id, controller)
    try {
      const payload = pushPayload(device.base, note)
      const code = await webPush.send(device, payload, keys.read(), controller.signal)
      if (code === 404 || code === 410) remove(id)
      return code >= 200 && code < 300
    } catch {
      // Transport errors may contain the secret endpoint URL.
      if (!controller.signal.aborted) console.warn('[phone-alerts] Push service unavailable.')
      return false
    } finally { pending.delete(id) }
  }

  async function test(id) {
    const device = devices.read().find(row => row.id === id)
    if (!device) throw httpError(404, 'This device is no longer registered.')
    const ok = await deliver(device, { title: 'Feather', body: 'Phone alerts are on. Tap to open Feather.' })
    if (!ok) {
      if (!devices.read().some(d => d.id === id)) throw httpError(410, 'This subscription expired. Turn alerts on again.')
      throw httpError(502, 'The push service did not accept the test. Try again.')
    }
    return status()
  }

  async function tick() {
    if (closed || running || config.readOnly) return
    let recipients = devices.read()
    if (!recipients.length) return
    running = true
    try {
      const history = sent.read()
      const cards = inbox.list().filter(card => pendingChat(card, now()))
      const ids = new Set(cards.map(card => card.id))
      for (const id of checked.keys()) if (!ids.has(id)) checked.delete(id)
      let sessions
      for (const card of cards) {
        if (closed || !recipients.length || Object.values(history).filter(t => t > now() - HOUR).length >= MAX_HOUR) break
        if (now() - card.updatedAt < SETTLE || checked.get(card.id) === card.updatedAt) continue
        const rows = recipients.filter(d => d.addedAt <= card.updatedAt)
        if (!rows.length) continue
        sessions ??= chatsState.read()
        let page
        try { page = chats.getMessages(card.sessionId, 200, 0, { compact: true }) }
        catch (err) {
          if (err.status !== 503) console.warn('[phone-alerts] Chat history unavailable.')
          continue
        }
        if (page.working || now() - Date.parse(page.messages.at(-1)?.timestamp) < SETTLE) continue
        const note = chatAlert(card, sessions[card.sessionId], page, now())
        if (!note || history[note.key] || rows.every(d => d.addedAt > note.at)) {
          checked.set(card.id, card.updatedAt)
          continue
        }
        // Earlier sends may have taken several seconds. A read, snooze or new
        // reply while we were waiting cancels this alert.
        const current = inbox.list().find(c => c.id === card.id)
        if (current?.updatedAt !== card.updatedAt || !pendingChat(current, now())) continue
        const accepted = await Promise.all(rows.filter(d => d.addedAt <= note.at).map(d => deliver(d, note)))
        recipients = devices.read()
        sessions = null
        if (accepted.some(Boolean)) {
          history[note.key] = now()
          sent.update(() => Object.fromEntries(Object.entries(history).filter(([, t]) => t > now() - 7 * 24 * HOUR)))
          checked.set(card.id, card.updatedAt)
        }
      }
    } finally { running = false }
  }

  function schedule() {
    if (!started || config.readOnly) return
    if (!devices.read().length) {
      clearInterval(timer)
      timer = null
      checked.clear()
    } else if (!timer) {
      timer = setInterval(() => tick().catch(() => console.warn('[phone-alerts] Could not check for new replies.')), 15_000)
      timer.unref()
    }
  }

  function start() {
    closed = false
    started = true
    try { schedule() } catch { console.warn('[phone-alerts] Check device state before enabling alerts.') }
  }

  function close() {
    closed = true
    started = false
    clearInterval(timer)
    timer = null
    for (const controller of pending.values()) controller.abort()
  }

  return { status, key, subscribe, test, remove, start, tick, close }
}

export function installPhoneAlertRoutes(app, { config, wrap, phoneAlerts }) {
  const root = '/api/phone-alerts'
  app.use(root, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  app.get(root, wrap(phoneAlerts.status))
  app.post(root + '/key', wrap(phoneAlerts.key))
  app.post(root + '/subscribe', wrap(req => phoneAlerts.subscribe(req.body, appBase(config, req))))
  app.post(root + '/test', wrap(req => phoneAlerts.test(req.body?.id)))
  app.post(root + '/unsubscribe', wrap(req => phoneAlerts.remove(req.body?.id)))
}
