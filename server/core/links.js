import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

const AUTO_FRONT_NAMES = ['FRONT.md', 'front.html', 'front.md', 'FRONT.html']
const MAX_LINKS = 24

export function normalizeLinkTarget(raw, home) {
  if (typeof raw !== 'string') throw httpError(400, 'target must be a string')
  const value = raw.trim()
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw httpError(400, 'invalid link target')
  }
  if (/^https?:\/\//i.test(value)) {
    let url
    try { url = new URL(value) } catch { throw httpError(400, 'invalid web URL') }
    if (!url.hostname || url.username || url.password) throw httpError(400, 'invalid web URL')
    return { kind: 'web', target: url.href }
  }
  const file = value === '~' || value.startsWith('~/') ? path.join(home, value.slice(1)) : value
  if (!file.startsWith('/')) throw httpError(400, 'target must be an absolute path or http(s) URL')
  return { kind: 'file', target: path.resolve(file) }
}

function normalizeLabel(raw, link) {
  const label = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
  if (label.length > 100) throw httpError(400, 'label exceeds 100 characters')
  if (label) return label
  return link.kind === 'web' ? new URL(link.target).hostname : path.basename(link.target) || link.target
}

function detectAutoFront(cwd) {
  if (!cwd) return null
  for (const name of AUTO_FRONT_NAMES) {
    const full = path.join(cwd, name)
    try {
      const stat = fs.statSync(full)
      if (stat.isFile()) return { label: 'Front page', target: full, kind: 'file', front: true, auto: true, mtimeMs: stat.mtimeMs }
    } catch {}
  }
  return null
}

export function createLinksService({ chatsState, home, onFrontChanged = () => {}, resolveDriverForPeer = () => null }) {
  const frontWatchers = new Map() // chatId -> { target, watcher }

  function watchFront(chatId, target) {
    const existing = frontWatchers.get(chatId)
    if (existing?.target === target) return
    if (existing) { try { existing.watcher.close() } catch {}; frontWatchers.delete(chatId) }
    if (!target) return
    const dir = path.dirname(target)
    const file = path.basename(target)
    try {
      const watcher = fs.watch(dir, (_ev, fn) => {
        if (fn !== file) return
        try {
          const stat = fs.statSync(target)
          onFrontChanged(chatId, { target, mtimeMs: stat.mtimeMs })
        } catch {}
      })
      watcher.on('error', () => {})
      frontWatchers.set(chatId, { target, watcher })
    } catch {}
  }

  function list(chatId) {
    const entry = chatsState.read()[chatId]
    const explicit = Array.isArray(entry?.links) ? entry.links : []
    const enriched = explicit.map(link => {
      if (link.kind !== 'file') return link
      try {
        const stat = fs.statSync(link.target)
        return { ...link, mtimeMs: stat.mtimeMs, ...(stat.isFile() ? {} : { missing: true }) }
      } catch { return { ...link, missing: true } }
    })
    const hasExplicitFront = enriched.some(l => l.front)
    if (!hasExplicitFront && !entry?.frontDisabled) {
      const auto = detectAutoFront(entry?.cwd)
      if (auto && !enriched.some(l => l.target === auto.target)) enriched.unshift(auto)
    }
    const activeFront = enriched.find(l => l.front && l.kind === 'file' && !l.missing)
    if (activeFront) watchFront(chatId, activeFront.target)
    return enriched
  }

  function hasFrontPage(entry) {
    if (Array.isArray(entry?.links) && entry.links.some(l => l.front)) return true
    if (!entry?.frontDisabled && detectAutoFront(entry?.cwd)) return true
    return false
  }

  function mutate(chatId, fn) {
    chatsState.update(meta => {
      const entry = meta[chatId] || {}
      const links = Array.isArray(entry.links) ? entry.links.map(l => ({ ...l })) : []
      const nextLinks = fn(links, entry)
      const next = { ...entry, links: nextLinks }
      if (!nextLinks.length) delete next.links
      return { ...meta, [chatId]: next }
    })
    const latest = list(chatId)
    onFrontChanged(chatId, { links: latest })
    return latest
  }

  function upsert(chatId, body) {
    const link = normalizeLinkTarget(body.target, home)
    const label = normalizeLabel(body.label, link)
    if (body.front !== undefined && typeof body.front !== 'boolean') throw httpError(400, 'front must be a boolean')
    if (body.front && link.kind !== 'file') throw httpError(400, 'front page must be a file')
    return mutate(chatId, (links, entry) => {
      const idx = links.findIndex(l => l.target === link.target)
      if (idx < 0 && links.length >= MAX_LINKS) throw httpError(409, `maximum ${MAX_LINKS} links reached`)
      const front = body.front ?? (idx >= 0 ? !!links[idx].front : false)
      const item = { label, target: link.target, kind: link.kind, ...(front ? { front: true } : {}) }
      if (front) {
        for (const l of links) delete l.front
        delete entry.frontDisabled
      }
      if (idx >= 0) links[idx] = item
      else links.push(item)
      return links
    })
  }

  function remove(chatId, target) {
    const { target: normalized } = normalizeLinkTarget(target, home)
    return mutate(chatId, (links, entry) => {
      const next = links.filter(l => l.target !== normalized)
      if (next.length === links.length) {
        const auto = detectAutoFront(entry.cwd)
        if (auto?.target === normalized) { entry.frontDisabled = true; return next }
        throw httpError(404, 'link not found')
      }
      return next
    })
  }

  function clearFront(chatId) {
    return mutate(chatId, (links, entry) => {
      for (const l of links) delete l.front
      entry.frontDisabled = true
      return links
    })
  }

  function reorder(chatId, targets) {
    if (!Array.isArray(targets)) throw httpError(400, 'targets must be an array')
    return mutate(chatId, links => {
      const byTarget = new Map(links.map(l => [l.target, l]))
      const seen = new Set()
      const ordered = []
      for (const t of targets) {
        if (typeof t !== 'string' || seen.has(t) || !byTarget.has(t)) {
          throw httpError(409, 'stale or duplicate link target in reorder')
        }
        seen.add(t)
        ordered.push(byTarget.get(t))
      }
      if (ordered.length !== links.length) throw httpError(409, 'reorder target list does not match current links')
      return ordered
    })
  }

  function agentAction(chatId, body = {}) {
    const { action } = body
    let targetChat = chatId
    if (body.chat && body.chat !== chatId) {
      const driverId = resolveDriverForPeer(chatId)
      if (!driverId || body.chat !== driverId || action !== 'add' || body.front !== true) {
        throw httpError(403, 'a sidecar peer may only set its driver front page')
      }
      targetChat = driverId
    }
    if (action === 'read') return { links: list(targetChat) }
    if (action === 'add') return { chat: targetChat, links: upsert(targetChat, body) }
    if (action === 'remove') return { chat: targetChat, links: remove(targetChat, body.target) }
    if (action === 'clear-front') return { chat: targetChat, links: clearFront(targetChat) }
    throw httpError(400, 'action must be read, add, remove, or clear-front')
  }

  function closeAll() {
    for (const { watcher } of frontWatchers.values()) { try { watcher.close() } catch {} }
    frontWatchers.clear()
  }

  return { list, hasFrontPage, upsert, remove, clearFront, reorder, agentAction, closeAll }
}
