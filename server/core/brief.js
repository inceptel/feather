import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createJsonState, isRecord } from '../state.js'
import { httpError } from '../config.js'

export const BRIEF_BUCKETS = new Set(['read', 'buy', 'watch'])
const MAX_ITEMS = 500
const SCRATCHPAD_FILE = 'SCRATCHPAD.md'

function cleanStr(val, max = 500) {
  return typeof val === 'string' ? val.trim().slice(0, max) : ''
}

function cleanUrl(val) {
  const s = cleanStr(val, 2000)
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.toString()
  } catch { return '' }
}

function cleanTakeaways(val) {
  if (!Array.isArray(val)) return []
  return val.map(v => cleanStr(v, 280)).filter(Boolean).slice(0, 8)
}

export function createBriefService({ file, wikiDir, createChat = null, onUpdate = () => {} }) {
  const state = createJsonState({
    file,
    defaultValue: () => ({ items: [] }),
    validate: doc => isRecord(doc) && Array.isArray(doc.items),
  })
  const scratchpadPath = path.join(path.resolve(wikiDir), SCRATCHPAD_FILE)

  function list({ bucket = 'all', status = 'open' } = {}) {
    const all = state.read().items
    return all
      .filter(it => (status === 'all' ? true : it.status === status))
      .filter(it => (bucket === 'all' || !bucket ? true : it.bucket === bucket))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  function counts() {
    const all = state.read().items
    const c = { read: 0, buy: 0, watch: 0, archived: 0, totalOpen: 0 }
    for (const it of all) {
      if (it.status === 'archived') { c.archived++; continue }
      c.totalOpen++
      if (it.bucket === 'read' || it.bucket === 'buy' || it.bucket === 'watch') c[it.bucket]++
    }
    return c
  }

  function get(id) {
    return state.read().items.find(it => it.id === id) || null
  }

  function add(input = {}) {
    const bucket = BRIEF_BUCKETS.has(input.bucket) ? input.bucket : 'read'
    const url = cleanUrl(input.url)
    const title = cleanStr(input.title, 180) || url || cleanStr(input.summary, 90) || 'Saved item'
    const summary = cleanStr(input.summary, 2400)
    const takeaways = cleanTakeaways(input.takeaways)
    const note = cleanStr(input.note, 1000)
    const price = cleanStr(input.price, 40) || null
    const source = cleanStr(input.source, 80) || (url ? (() => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return 'web' } })() : 'note')
    const now = Date.now()

    let saved
    state.update(doc => {
      const items = [...doc.items]
      const existingIdx = (!input.allowDuplicate && url)
        ? items.findIndex(x => x.url === url && x.status === 'open')
        : -1
      if (existingIdx >= 0) {
        const prev = items[existingIdx]
        saved = {
          ...prev,
          bucket,
          title: title || prev.title,
          summary: summary || prev.summary,
          takeaways: takeaways.length ? takeaways : prev.takeaways,
          note: note || prev.note,
          price: price || prev.price,
          chatId: input.chatId || prev.chatId || null,
          updatedAt: now,
        }
        items[existingIdx] = saved
      } else {
        saved = {
          id: randomUUID(),
          bucket,
          status: 'open',
          title,
          url,
          summary,
          takeaways,
          note,
          price,
          source,
          chatId: input.chatId || null,
          createdAt: now,
          updatedAt: now,
        }
        items.unshift(saved)
      }
      return { items: items.slice(0, MAX_ITEMS) }
    })
    onUpdate({ action: 'add', item: saved, counts: counts() })
    return saved
  }

  function update(id, patch = {}) {
    let updated = null
    state.update(doc => ({
      items: doc.items.map(it => {
        if (it.id !== id) return it
        const next = { ...it, updatedAt: Date.now() }
        if (patch.status === 'open' || patch.status === 'archived') next.status = patch.status
        if (BRIEF_BUCKETS.has(patch.bucket)) next.bucket = patch.bucket
        if (typeof patch.title === 'string' && patch.title.trim()) next.title = cleanStr(patch.title, 180)
        if (typeof patch.summary === 'string') next.summary = cleanStr(patch.summary, 2400)
        if (typeof patch.note === 'string') next.note = cleanStr(patch.note, 1000)
        if (typeof patch.price === 'string' || patch.price === null) next.price = patch.price ? cleanStr(patch.price, 40) : null
        if (Array.isArray(patch.takeaways)) next.takeaways = cleanTakeaways(patch.takeaways)
        if (typeof patch.chatId === 'string' || patch.chatId === null) next.chatId = patch.chatId
        updated = next
        return next
      }),
    }))
    if (!updated) throw httpError(404, 'brief item not found')
    onUpdate({ action: 'update', item: updated, counts: counts() })
    return updated
  }

  function remove(id) {
    let found = false
    state.update(doc => {
      const next = doc.items.filter(it => {
        if (it.id === id) { found = true; return false }
        return true
      })
      return { items: next }
    })
    if (!found) throw httpError(404, 'brief item not found')
    onUpdate({ action: 'remove', id, counts: counts() })
    return { ok: true, id }
  }

  async function discuss(id, extraPrompt = '') {
    const item = get(id)
    if (!item) throw httpError(404, 'brief item not found')
    if (!createChat) throw httpError(501, 'chat creation unavailable')
    const lines = [
      `Saved ${item.bucket} item: ${item.title}`,
      item.url ? `URL: ${item.url}` : '',
      item.price ? `Price: ${item.price}` : '',
      item.summary ? `\nSummary:\n${item.summary}` : '',
      item.takeaways?.length ? `\nKey takeaways:\n${item.takeaways.map(t => `- ${t}`).join('\n')}` : '',
      item.note ? `\nMy note: ${item.note}` : '',
      extraPrompt ? `\nFollow-up: ${extraPrompt}` : '\nLet’s discuss this — give me your take and next steps.',
    ].filter(Boolean).join('\n')
    const session = await createChat({ title: item.title.slice(0, 72), prompt: lines })
    const updated = update(id, { chatId: session.id })
    return { ok: true, item: updated, session }
  }

  function readScratchpad() {
    try { return { path: scratchpadPath, content: fs.readFileSync(scratchpadPath, 'utf8') } }
    catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[brief] scratchpad read failed: ${e.message}`)
      return { path: scratchpadPath, content: '' }
    }
  }

  function writeScratchpad(content) {
    if (typeof content !== 'string') throw httpError(400, 'content must be a string')
    if (content.length > 128_000) throw httpError(400, 'scratchpad exceeds 128 KB limit')
    fs.mkdirSync(path.dirname(scratchpadPath), { recursive: true })
    const tmp = `${scratchpadPath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, scratchpadPath)
    return { path: scratchpadPath, bytes: Buffer.byteLength(content, 'utf8') }
  }

  return { list, counts, get, add, update, remove, discuss, readScratchpad, writeScratchpad }
}
