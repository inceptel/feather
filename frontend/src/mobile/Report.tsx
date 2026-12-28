import { onCleanup, onMount } from 'solid-js'
import { downloadPathFromHref } from '../lib/fileTransfer'
import { appBasePath, pageUrl } from '../lib/path'
import { resourceFor, type Resource } from './workspace'

// Opaque origin. A local page can run its own charts but cannot access Feather's
// window, terminal, storage or navigation. Only explicitly clicked links leave
// the frame. The parent still classifies every target like a chat link.
function bridge(token: string, initial: number, fragment: string) {
  document.currentScript?.remove()
  const send = window.parent.postMessage.bind(window.parent)
  const remember = () => send({ token, top: window.scrollY }, '*')
  const report = (url: string, label = '', download = false) => {
    remember()
    send({ token, url, label, download }, '*')
  }
  const original = new URL(document.baseURI)
  let handling = false
  function go(hash: string) {
    try { document.getElementById(decodeURIComponent(hash))?.scrollIntoView() }
    catch { document.getElementById(hash)?.scrollIntoView() }
  }
  window.addEventListener('click', event => {
    if (!event.isTrusted) return
    handling = true
    setTimeout(() => { handling = false }, 0)
    const a = event.target instanceof Element && event.target.closest('a')
    if (!a) return
    const raw = a.getAttribute('href')?.trim()
    if (!raw || /^(?:blob|data|mailto|tel):/i.test(raw)) return
    const wantDownload = a.hasAttribute('download')
    event.preventDefault()
    if (raw.startsWith('#')) { go(raw.slice(1)); return }
    let url: URL
    try { url = new URL(raw, original) } catch { return }
    if (!wantDownload && url.hash && original.pathname === url.pathname && original.origin === url.origin) {
      go(url.hash.slice(1))
      return
    }
    const local = /^\/(?:home|Users|mnt|tmp|workspace|var)\//.test(raw)
    report(local ? raw : url.href, a.textContent || '', wantDownload)
    handling = false
  }, true)
  window.open = (url?: string | URL) => {
    if (handling && url) { handling = false; report(new URL(String(url), original).href) }
    return null
  }
  window.addEventListener('load', () => {
    if (initial > 0) window.scrollTo(0,initial)
    else if (fragment) go(fragment)
  }, { once: true })
  let pending = 0
  window.addEventListener('scroll', () => {
    clearTimeout(pending)
    pending = window.setTimeout(remember, 180)
  })
  document.addEventListener('visibilitychange', () => { if (document.hidden) remember() })
}

export function Report(props: {
  path: string; html: string; fragment?: string; initial: number
  save: (n: number) => void; open: (r: Resource) => void; download?: (path: string) => void
}) {
  const token = crypto.randomUUID()
  const base = new URL(pageUrl(props.path), location.origin).href.replace(/"/g,'%22')
  let frame!: HTMLIFrameElement
  const hash = JSON.stringify(props.fragment || '').replaceAll('<', '\\u003c')
  const script = '(' + bridge.toString() + ')(' + JSON.stringify(token) + ',' + Number(props.initial || 0) + ',' + hash + ')'
  const head = '<base href="' + base + '"><script>' + script + '</script>'
  let html = props.html
  const at = html.match(/<head(?:\s[^>]*)?>/i)
  if (at && at.index !== undefined && !/<script\b/i.test(html.slice(0, at.index))) {
    const end = at.index + at[0].length
    html = html.slice(0,end) + head + html.slice(end)
  } else html = '<!doctype html>' + head + html.replace(/<!doctype html>/i,'')
  onMount(() => {
    const receive = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.data?.token !== token || e.origin !== 'null') return
      if (Number.isFinite(e.data.top)) { props.save(e.data.top); return }
      if (typeof e.data.url !== 'string' || typeof e.data.label !== 'string') return
      const dlPath = downloadPathFromHref(e.data.url, location.origin, appBasePath())
      const item = resourceFor(e.data.url, e.data.label)
      if ((dlPath || e.data.download) && props.download) {
        const target = dlPath || (item?.kind === 'file' ? item.target : null)
        if (target) { props.download(target); return }
      }
      if (item) props.open(item)
    }
    window.addEventListener('message', receive)
    onCleanup(() => window.removeEventListener('message', receive))
  })
  return <iframe ref={frame} class="reading-frame" title="Local page" sandbox="allow-scripts allow-downloads"
    referrerpolicy="no-referrer" srcdoc={html} />
}
