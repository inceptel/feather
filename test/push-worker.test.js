import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

function worker(windows = []) {
  const on = {}, shown = [], opened = []
  const self = {
    registration: { scope: 'https://feather.example/', showNotification: async (title, options) => { shown.push({ title, ...options }) } },
    addEventListener: (name, fn) => { on[name] = fn }, skipWaiting() {},
    clients: { claim() {}, matchAll: async () => windows, openWindow: async url => { opened.push(url) } },
  }
  new Function('self', fs.readFileSync(new URL('../frontend/public/sw.js', import.meta.url), 'utf8'))(self)
  const fire = async (name, event) => { let work; on[name]({ ...event, waitUntil: p => { work = p } }); await work }
  return { fire, shown, opened }
}
const click = url => ({ notification: { close() {}, data: { url } } })

test('an alert shows its words and opens its chat', async () => {
  const w = worker()
  await w.fire('push', { data: { json: () => ({ web_push: 8030, notification: { title: 'Film', body: 'Done', navigate: 'https://feather.example/#a' } }) } })
  assert.equal(w.shown[0].title, 'Film')
  assert.equal(w.shown[0].data.url, 'https://feather.example/#a')
  await w.fire('notificationclick', click('https://feather.example/#a'))
  assert.deepEqual(w.opened, ['https://feather.example/#a'])
})
test('an open app is reused, a refusing one falls back, and another site never opens', async () => {
  const went = []
  const open = worker([{ navigate: async u => went.push(u), focus: async () => {} }])
  await open.fire('notificationclick', click('https://feather.example/#b'))
  assert.deepEqual([went, open.opened], [['https://feather.example/#b'], []])
  const framed = worker([{ frameType: 'nested', navigate: async u => went.push('frame ' + u), focus: async () => {} }, { frameType: 'top-level', navigate: async u => went.push(u), focus: async () => {} }])
  await framed.fire('notificationclick', click('https://feather.example/#d'))
  assert.equal(went.at(-1), 'https://feather.example/#d')
  const stuck = worker([{ navigate: async () => { throw new TypeError() }, focus: async () => {} }])
  await stuck.fire('notificationclick', click('https://feather.example/#c'))
  assert.deepEqual(stuck.opened, ['https://feather.example/#c'])
  const other = worker()
  await other.fire('notificationclick', click('https://elsewhere.example/'))
  assert.deepEqual(other.opened, [])
})
test('an unreadable push is ignored', async () => {
  const w = worker()
  await w.fire('push', { data: { json: () => { throw new Error('bad') } } })
  assert.deepEqual(w.shown, [])
})
