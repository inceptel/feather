/// <reference types="vite/client" />
import bridge from './bridge.js?raw'
import { fileUrl } from '../lib/path'
import { boundedText } from './protocol'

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
