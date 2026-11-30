import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { httpError } from '../config.js'
import { BRIEF_BUCKETS } from './brief.js'

const URL_RE = /https?:\/\/[^\s<>()]+/i
const X_STATUS_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]+)\/status\/(\d+)/i
const YT_RE = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch|shorts)|youtu\.be\/)/i

const BUY_HOSTS = ['amazon.', 'a.co', 'ebay.', 'homedepot.', 'lowes.', 'walmart.', 'target.', 'bestbuy.', 'etsy.', 'rei.', 'westmarine.', 'defender.', 'backcountry.', 'costco.', 'craigslist.']
const WATCH_HOSTS = ['youtube.', 'youtu.be', 'imdb.', 'letterboxd.', 'netflix.', 'tv.apple.', 'hulu.', 'max.com', 'rottentomatoes.', 'spotify.', 'podcasts.apple.', 'vimeo.']
const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\]|172\.(1[6-9]|2\d|3[01])\.)/i

function isSafeExternalUrl(raw) {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (PRIVATE_HOST_RE.test(u.hostname)) return false
    return true
  } catch { return false }
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
}

function stripHtml(html) {
  const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const descMatch = html.match(/<meta[^>]+(?:name|property)=["'](?:og:description|description)["'][^>]+content=["']([^"']+)["']/i)
  const priceMatch = html.match(/property=["']product:price:amount["'][^>]+content=["']([0-9.,]+)["']/i)
    || html.match(/"price"\s*:\s*"?\$?([0-9]+(?:\.[0-9]{2})?)"?/i)
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    title: decodeHtmlEntities(titleMatch?.[1] || '').trim().slice(0, 180),
    description: decodeHtmlEntities(descMatch?.[1] || '').trim().slice(0, 400),
    price: priceMatch?.[1] ? `$${priceMatch[1]}` : null,
    text: decodeHtmlEntities(body).slice(0, 3500),
  }
}

export function guessBucket({ url = '', text = '', note = '' }) {
  const combined = `${url} ${note} ${text}`.toLowerCase()
  if (url) {
    try {
      const host = new URL(url).hostname.toLowerCase()
      if (BUY_HOSTS.some(h => host.includes(h))) return 'buy'
      if (WATCH_HOSTS.some(h => host.includes(h))) return 'watch'
    } catch {}
  }
  if (/\b(buy|price|cart|amazon|order|wishlist|shop)\b/i.test(note)) return 'buy'
  if (/\b(watch|movie|show|series|episode|podcast|netflix|imdb)\b/i.test(note)) return 'watch'
  if (/\b(movie|tv show|season \d|watch later)\b/i.test(combined)) return 'watch'
  return 'read'
}

async function fetchUrlContext(url, fetchImpl) {
  if (!isSafeExternalUrl(url)) return { title: '', text: '', price: null, source: '' }
  const host = new URL(url).hostname.replace(/^www\./, '')
  const xMatch = X_STATUS_RE.exec(url)
  if (xMatch) {
    try {
      const res = await fetchImpl(`https://api.fxtwitter.com/${xMatch[1]}/status/${xMatch[2]}`, {
        headers: { 'User-Agent': 'Feather-Intake/3.0' },
        signal: AbortSignal.timeout(6000),
      })
      if (res.ok) {
        const data = await res.json()
        const tw = data?.tweet
        if (tw) {
          const author = tw.author?.screen_name ? `@${tw.author.screen_name}` : `@${xMatch[1]}`
          const qt = tw.quote?.text ? `\n\nQuoted (${tw.quote.author?.screen_name || 'post'}): ${tw.quote.text}` : ''
          return {
            title: `${author}: ${(tw.text || '').split('\n')[0].slice(0, 110)}`,
            text: `${author}: ${tw.text || ''}${qt}`.slice(0, 4000),
            price: null,
            source: `x.com/${xMatch[1]}`,
          }
        }
      }
    } catch (e) { console.warn(`[intake] fxtwitter failed: ${e.message}`) }
  }

  if (YT_RE.test(url)) {
    try {
      const res = await fetchImpl(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, {
        signal: AbortSignal.timeout(5000),
      })
      if (res.ok) {
        const data = await res.json()
        return {
          title: String(data.title || '').slice(0, 180),
          text: `YouTube video by ${data.author_name || 'Unknown'}: ${data.title || ''}`,
          price: null,
          source: 'youtube.com',
        }
      }
    } catch (e) { console.warn(`[intake] yt oembed failed: ${e.message}`) }
  }

  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FeatherIntake/3.0)', Accept: 'text/html,text/plain;q=0.9' },
      signal: AbortSignal.timeout(6000),
    })
    if (res.ok) {
      const raw = (await res.text()).slice(0, 140_000)
      const parsed = stripHtml(raw)
      return {
        title: parsed.title,
        text: [parsed.description, parsed.text].filter(Boolean).join('\n').slice(0, 3800),
        price: parsed.price,
        source: host,
      }
    }
  } catch (e) { console.warn(`[intake] fetch failed for ${host}: ${e.message}`) }
  return { title: '', text: '', price: null, source: host }
}

export function createIntakeService({
  tokenFile,
  brief,
  inbox = null,
  llm = null,
  createChat = null,
  readUserPrefs = () => '',
  fetchImpl = globalThis.fetch,
}) {
  function ensureToken() {
    try {
      const existing = fs.readFileSync(tokenFile, 'utf8').trim()
      if (existing.length >= 32) return existing
    } catch (e) { if (e.code !== 'ENOENT') console.warn(`[intake] token read failed: ${e.message}`) }
    const token = randomBytes(32).toString('hex')
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(tokenFile, token + '\n', { mode: 0o600 })
    return token
  }

  function rotateToken() {
    const token = randomBytes(32).toString('hex')
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(tokenFile, token + '\n', { mode: 0o600 })
    return token
  }

  function validateToken(provided) {
    const raw = String(provided || '').trim().replace(/^Bearer\s+/i, '')
    if (!raw) return false
    const expected = ensureToken()
    const a = Buffer.from(raw)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  async function capture(body = {}) {
    let url = typeof body.url === 'string' ? body.url.trim() : ''
    let text = typeof body.text === 'string' ? body.text.trim() : ''
    let note = typeof body.note === 'string' ? body.note.trim() : ''
    if (!url && text) {
      const m = URL_RE.exec(text)
      if (m) {
        url = m[0].replace(/[.,;!?]+$/, '')
        const remainder = text.replace(m[0], '').trim()
        if (remainder && !note) note = remainder
      }
    }
    if (!url && !text && !note) throw httpError(400, 'url, text, or note is required')

    const extracted = url ? await fetchUrlContext(url, fetchImpl) : { title: '', text, price: null, source: 'note' }
    const combinedText = [extracted.text, text && text !== url ? text : ''].filter(Boolean).join('\n').slice(0, 4000)
    const forcedBucket = BRIEF_BUCKETS.has(body.bucket) ? body.bucket : null
    const fallbackBucket = forcedBucket || guessBucket({ url, text: combinedText, note })

    let result = {
      bucket: fallbackBucket,
      title: String(body.title || '').trim() || extracted.title || (url || note || text).slice(0, 100),
      summary: combinedText.split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 360) || note || url,
      takeaways: [],
      price: extracted.price,
      spawnChat: Boolean(body.spawnChat),
    }

    if (llm?.complete && (combinedText || note || url)) {
      const prefs = readUserPrefs()
      const system = `You are Feather's zero-friction intake router. Classify and distill a captured link or note for the user.
Return ONLY valid JSON with keys:
- "bucket": "read" (articles, X posts, newsletters, docs, deep dives) | "buy" (products, gear, listings, shopping) | "watch" (movies, TV shows, YouTube entertainment, podcasts, books)
- "title": crisp 4-10 word title (no clickbait, no raw URLs)
- "summary": 1-2 crisp sentences (<=240 chars) capturing the core substance or why it's interesting
- "takeaways": array of 2-4 sharp, concrete bullets (<=120 chars each)
- "price": string like "$49.99" if this is a product with a known price, else null
- "spawnChat": boolean (true ONLY if the user's note asks an explicit question or action to perform right now)
${prefs ? `\nUser preferences:\n${prefs.slice(0, 1400)}` : ''}`
      const userPrompt = [
        url ? `URL: ${url}` : '',
        note ? `User note: ${note}` : '',
        extracted.title ? `Page title: ${extracted.title}` : '',
        extracted.price ? `Detected price: ${extracted.price}` : '',
        combinedText ? `Content:\n${combinedText.slice(0, 3200)}` : '',
      ].filter(Boolean).join('\n\n')
      try {
        const res = await llm.complete({ system, user: userPrompt, maxTokens: 380, temperature: 0.15, json: true })
        const obj = JSON.parse(res.text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
        result = {
          bucket: forcedBucket || (BRIEF_BUCKETS.has(obj.bucket) ? obj.bucket : fallbackBucket),
          title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 160) : result.title,
          summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim().slice(0, 600) : result.summary,
          takeaways: Array.isArray(obj.takeaways) ? obj.takeaways.map(x => String(x || '').trim()).filter(Boolean).slice(0, 5) : [],
          price: typeof obj.price === 'string' && obj.price.trim() ? obj.price.trim().slice(0, 40) : result.price,
          spawnChat: Boolean(body.spawnChat || (note && obj.spawnChat)),
        }
      } catch (e) { console.warn(`[intake] LLM route fallback: ${e.message}`) }
    }

    let chatId = null
    if (result.spawnChat && createChat) {
      const prompt = [
        `Captured via Feather Intake:`,
        url ? `URL: ${url}` : '',
        note ? `Instruction: ${note}` : '',
        result.summary ? `\nExtracted summary: ${result.summary}` : '',
        result.takeaways.length ? `\nKey points:\n${result.takeaways.map(t => `- ${t}`).join('\n')}` : '',
      ].filter(Boolean).join('\n')
      const session = await createChat({ title: result.title.slice(0, 72), prompt })
      chatId = session.id
    }

    const item = brief.add({
      bucket: result.bucket,
      title: result.title,
      url,
      summary: result.summary,
      takeaways: result.takeaways,
      note,
      price: result.price,
      source: extracted.source || 'capture',
      chatId,
    })

    if (inbox?.addDigest && (body.notifyInbox || chatId)) {
      await inbox.addDigest({
        title: `Captured → ${result.bucket}: ${result.title}`,
        summary: result.summary,
        sessionId: chatId,
        links: url ? [{ label: extracted.source || 'Link', target: url }] : [],
        kind: chatId ? 'update' : 'digest',
      }).catch(e => console.warn(`[intake] inbox notify failed: ${e.message}`))
    }

    return { ok: true, item, chatId }
  }

  return { ensureToken, rotateToken, validateToken, capture }
}
