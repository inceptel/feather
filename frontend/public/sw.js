// Keep the worker confined to the installed app. No private API, navigation,
// file, media, or chat responses enter Cache Storage. Never queue a send.
const root = new URL(self.registration.scope)
const offline = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#101619"><title>Feather · Offline</title>
<style>body{background:#101619;color:#f1f5f4;font:16px/1.5 system-ui;margin:0;min-height:100dvh;display:grid;place-items:center}main{max-width:22em;padding:26px}h1{font-size:27px;margin:12px 0}p{color:#b4c1c1}button{min-height:48px;color:#0c1d17;background:#92eac3;border:0;border-radius:14px;padding:0 24px;font:inherit;font-weight:650}b{color:#92eac3}</style>
<main><b>Feather</b><h1>You’re offline</h1><p>Reconnect to load your chats. Your saved drafts and tabs stay on this device.</p><button onclick="location.reload()">Try again</button></main><script>window.addEventListener('online',()=>setTimeout(()=>{if(navigator.onLine)location.reload()},450))</script></html>`
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || request.mode !== 'navigate') return
  const url = new URL(request.url)
  if (url.origin !== root.origin || ![root.pathname, root.pathname + 'index.html'].includes(url.pathname)) return
  event.respondWith(fetch(request).catch(() => new Response(offline, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })))
})

// Phone alerts. iPhones show Apple's declarative form by themselves and open
// its address in the installed app. Other browsers hand it to these listeners.
self.addEventListener('push', event => {
  let note
  try { note = event.data.json().notification } catch { return }
  if (!note?.title) return
  event.waitUntil(self.registration.showNotification(note.title, {
    body: note.body, tag: note.tag, icon: './mobile/feather-192.png', data: { url: note.navigate },
  }))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || './', root)
  if (url.origin !== root.origin) return
  event.waitUntil((async () => {
    // Pages shown inside the app are listed too. Only the app itself should move.
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find(c => c.frameType !== 'nested')
    try {
      if (open && await open.navigate(url.href)) return void await open.focus()
    } catch {}
    await self.clients.openWindow(url.href)
  })())
})
