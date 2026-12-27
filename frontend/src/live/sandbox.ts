/// <reference types="vite/client" />
import bridge from './bridge.js?raw'
import { fileUrl } from '../lib/path'
import { boundedText, companion, parseRules, type Rules } from './protocol'

const policy = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data: blob:', 'font-src data:', 'media-src data: blob:',
  "connect-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ')

export async function pageSource(path: string, signal: AbortSignal) {
  const res = await fetch(fileUrl(path), {cache:'no-store', signal, redirect:'error'})
  const html = await boundedText(res, 2 * 1024 * 1024)
  return '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<script>' + bridge + '</script>' + html.replace(/^\s*<!doctype[^>]*>/i, '')
}

// A project link marked #live, watch() or a data subscription enables updates.
// Revalidate at most once a second while visible. Allow creation after opening.
// Do not replace the iframe when the rules or data change.
export function watchSettings(path: string, update: (rules: Rules) => void, status: (failed: boolean) => void) {
  const controller = new AbortController()
  let timer = 0, previous: string | undefined, failed = false
  async function check() {
    const {signal} = controller
    let delay = 1000
    try {
      const res = await fetch(fileUrl(companion(path)), {cache:'no-cache', signal, redirect:'error'})
      const raw = res.status === 404 ? '{}' : await boundedText(res, 64 * 1024)
      if (signal.aborted) return
      if (res.status === 404) delay = 2500
      if (raw !== previous || failed) {
        const rules = parseRules(raw)
        update(rules)
        previous = raw
      }
      failed = false
      status(false)
    } catch (err) {
      if (signal.aborted) return
      if (!failed) console.warn('[live] settings unavailable', err)
      failed = true
      status(true)
      delay = 3000
    }
    if (!signal.aborted) timer = window.setTimeout(check, delay)
  }
  void check()
  return () => { controller.abort(); clearTimeout(timer) }
}
