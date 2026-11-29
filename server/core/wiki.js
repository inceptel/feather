import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { httpError } from '../config.js'

const execFileAsync = promisify(execFile)

async function loadSqlite() {
  const orig = process.emitWarning
  process.emitWarning = (w, ...rest) => {
    if (/SQLite is an experimental feature/.test(String(w?.message || w))) return
    return orig.call(process, w, ...rest)
  }
  try { return await import('node:sqlite') } finally { process.emitWarning = orig }
}

function buildFtsQuery(query) {
  return String(query || '').split(/\s+/).filter(Boolean)
    .map(t => t.split(/[^\p{L}\p{N}_]+/u).filter(Boolean))
    .filter(w => w.length)
    .map(w => `"${w.join(' ').replace(/"/g, '""')}"*`)
    .join(' ')
}

function splitSnippet(raw) {
  const parts = []
  const re = /\u0001([\s\S]*?)\u0002/g
  let last = 0, m
  while ((m = re.exec(raw))) {
    if (m.index > last) parts.push({ text: raw.slice(last, m.index), match: false })
    parts.push({ text: m[1], match: true })
    last = re.lastIndex
  }
  if (last < raw.length) parts.push({ text: raw.slice(last), match: false })
  return parts.map(p => ({ ...p, text: p.text.replace(/\s+/g, ' ') })).filter(p => p.text)
}

export function createWikiService({ wikiDir }) {
  let db = null
  let stmts = null
  let lastCommitAt = 0

  const ready = (async () => {
    const { DatabaseSync } = await loadSqlite()
    db = new DatabaseSync(':memory:')
    db.exec(`
      CREATE TABLE meta (page TEXT PRIMARY KEY, mtime_ms INTEGER NOT NULL, size INTEGER NOT NULL);
      CREATE VIRTUAL TABLE docs USING fts5(title, body, page UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
    `)
    stmts = {
      get: db.prepare('SELECT mtime_ms, size FROM meta WHERE page = ?'),
      all: db.prepare('SELECT page FROM meta'),
      upsert: db.prepare('INSERT INTO meta (page, mtime_ms, size) VALUES (?, ?, ?) ON CONFLICT(page) DO UPDATE SET mtime_ms=excluded.mtime_ms, size=excluded.size'),
      delMeta: db.prepare('DELETE FROM meta WHERE page = ?'),
      delDoc: db.prepare('DELETE FROM docs WHERE page = ?'),
      insDoc: db.prepare('INSERT INTO docs (title, body, page) VALUES (?, ?, ?)'),
      search: db.prepare(`SELECT page, title, bm25(docs) AS rank, snippet(docs, 1, char(1), char(2), '…', 16) AS snippet FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT ?`),
    }
  })()

  function resolveSafePage(name) {
    const clean = String(name || '').replace(/^\/+/, '')
    if (!clean || clean.includes('..') || clean.includes('\0') || !clean.endsWith('.md')) {
      throw httpError(400, 'invalid wiki page name')
    }
    const full = path.resolve(wikiDir, clean)
    const root = path.resolve(wikiDir)
    if (full !== root && !full.startsWith(root + path.sep)) throw httpError(403, 'outside wiki directory')
    return { name: clean, full }
  }

  function listPages() {
    if (!fs.existsSync(wikiDir)) return []
    const pages = []
    const walk = (dir, prefix = '') => {
      let ents
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const ent of ents) {
        if (ent.name.startsWith('.')) continue
        const full = path.join(dir, ent.name)
        const rel = prefix ? `${prefix}/${ent.name}` : ent.name
        if (ent.isDirectory()) { walk(full, rel); continue }
        if (!ent.isFile() || !ent.name.endsWith('.md')) continue
        try {
          const stat = fs.statSync(full)
          const head = fs.readFileSync(full, 'utf8').slice(0, 500)
          const title = head.match(/^#\s+(.+)$/m)?.[1]?.trim() || ent.name.replace(/\.md$/, '')
          pages.push({ page: rel, title, size: stat.size, mtimeMs: stat.mtimeMs, updatedAt: new Date(stat.mtimeMs).toISOString() })
        } catch {}
      }
    }
    walk(wikiDir)
    pages.sort((a, b) => (a.page === 'Home.md' ? -1 : b.page === 'Home.md' ? 1 : b.mtimeMs - a.mtimeMs))
    return pages
  }

  function readPage(name) {
    const { name: clean, full } = resolveSafePage(name)
    if (!fs.existsSync(full)) throw httpError(404, 'wiki page not found')
    const stat = fs.statSync(full)
    const content = fs.readFileSync(full, 'utf8')
    return { page: clean, content, mtimeMs: stat.mtimeMs, updatedAt: new Date(stat.mtimeMs).toISOString() }
  }

  function writePage(name, content) {
    const { name: clean, full } = resolveSafePage(name)
    if (typeof content !== 'string') throw httpError(400, 'content must be a string')
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf8')
    void commitIfDirty()
    return readPage(clean)
  }

  async function search(query, limit = 30) {
    await ready
    const expr = buildFtsQuery(query)
    if (!expr) return []
    const pages = listPages()
    const seen = new Set()
    for (const p of pages) {
      seen.add(p.page)
      const cur = stmts.get.get(p.page)
      if (cur && cur.mtime_ms === Math.floor(p.mtimeMs) && cur.size === p.size) continue
      try {
        const body = fs.readFileSync(path.join(wikiDir, p.page), 'utf8')
        stmts.delDoc.run(p.page)
        stmts.insDoc.run(p.title, body, p.page)
        stmts.upsert.run(p.page, Math.floor(p.mtimeMs), p.size)
      } catch {}
    }
    for (const { page } of stmts.all.all()) {
      if (!seen.has(page)) { stmts.delDoc.run(page); stmts.delMeta.run(page) }
    }
    try {
      return stmts.search.all(expr, limit).map(r => ({
        page: r.page,
        title: r.title,
        snippet: splitSnippet(r.snippet || ''),
        rank: r.rank,
      }))
    } catch { return [] }
  }

  async function history(page = null, limit = 20) {
    if (!fs.existsSync(path.join(wikiDir, '.git'))) return []
    const args = ['log', `-n${limit}`, '--format=%H\t%aI\t%s']
    if (page) args.push('--', resolveSafePage(page).name)
    try {
      const { stdout } = await execFileAsync('git', args, { cwd: wikiDir, timeout: 5000 })
      return stdout.split('\n').filter(Boolean).map(line => {
        const [hash, at, subject] = line.split('\t')
        return { hash: hash.slice(0, 7), at, subject }
      })
    } catch { return [] }
  }

  async function commitIfDirty() {
    if (Date.now() - lastCommitAt < 60_000) return { committed: false }
    if (!fs.existsSync(path.join(wikiDir, '.git'))) return { committed: false }
    lastCommitAt = Date.now()
    try {
      const { stdout } = await execFileAsync('git', ['status', '--porcelain', '--', '*.md'], { cwd: wikiDir, timeout: 5000 })
      const changed = stdout.split('\n').map(l => l.slice(3).trim()).filter(Boolean)
      if (!changed.length) return { committed: false }
      await execFileAsync('git', ['add', '--', ...changed], { cwd: wikiDir, timeout: 5000 })
      const names = changed.map(f => path.basename(f, '.md')).slice(0, 5).join(', ')
      const subject = `wiki: update ${names}${changed.length > 5 ? ` (+${changed.length - 5})` : ''}`
      await execFileAsync('git', ['commit', '-m', subject], { cwd: wikiDir, timeout: 5000 })
      return { committed: true, subject }
    } catch (err) {
      console.warn(`[wiki] git auto-commit failed: ${err.message}`)
      return { committed: false }
    }
  }

  return { listPages, readPage, writePage, search, history, commitIfDirty }
}
