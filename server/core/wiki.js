import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { httpError } from '../config.js'

const execFileAsync = promisify(execFile)
const STALE_MS = 14 * 86_400_000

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

function unquoteGitPath(raw) {
  const s = raw.trim()
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch { return s.slice(1, -1) }
  }
  return s
}

function nearestExistingRealpath(targetPath) {
  let cur = targetPath
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return fs.existsSync(cur) ? fs.realpathSync(cur) : path.resolve(cur)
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
      CREATE VIRTUAL TABLE docs USING fts5(page, title, body, tokenize = 'unicode61 remove_diacritics 2');
    `)
    stmts = {
      get: db.prepare('SELECT mtime_ms, size FROM meta WHERE page = ?'),
      all: db.prepare('SELECT page FROM meta'),
      upsert: db.prepare('INSERT INTO meta (page, mtime_ms, size) VALUES (?, ?, ?) ON CONFLICT(page) DO UPDATE SET mtime_ms=excluded.mtime_ms, size=excluded.size'),
      delMeta: db.prepare('DELETE FROM meta WHERE page = ?'),
      delDoc: db.prepare('DELETE FROM docs WHERE page = ?'),
      insDoc: db.prepare('INSERT INTO docs (page, title, body) VALUES (?, ?, ?)'),
      search: db.prepare(`SELECT page, title, bm25(docs) AS rank, snippet(docs, 2, char(1), char(2), '…', 16) AS snippet FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT ?`),
    }
  })()

  function resolveSafePage(name, { forWrite = false } = {}) {
    const clean = String(name || '').replace(/^\/+/, '')
    if (!clean || clean.includes('..') || clean.includes('\0') || !clean.endsWith('.md')) {
      throw httpError(400, 'invalid wiki page name')
    }
    for (const seg of clean.split('/')) {
      if (!seg || seg.startsWith('.') || seg.startsWith('_')) throw httpError(400, 'invalid wiki page segment')
    }
    const root = path.resolve(wikiDir)
    const full = path.resolve(root, clean)
    if (full !== root && !full.startsWith(root + path.sep)) throw httpError(403, 'outside wiki directory')

    if (fs.existsSync(root)) {
      const rootStat = fs.lstatSync(root)
      if (rootStat.isSymbolicLink()) throw httpError(403, 'wiki root cannot be a symlink')
      const realRoot = fs.realpathSync(root)
      if (fs.existsSync(full)) {
        const realFull = fs.realpathSync(full)
        if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
          throw httpError(403, 'symlink escapes wiki directory')
        }
      } else if (forWrite) {
        const realAncestor = nearestExistingRealpath(path.dirname(full))
        if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + path.sep)) {
          throw httpError(403, 'symlink escapes wiki directory')
        }
      }
    }
    return { name: clean, full }
  }

  function listPages() {
    if (!fs.existsSync(wikiDir)) return []
    const rootStat = fs.lstatSync(wikiDir)
    if (rootStat.isSymbolicLink()) return []
    const realRoot = fs.realpathSync(wikiDir)
    const now = Date.now()
    const pages = []
    const walk = (dir, prefix = '') => {
      let ents
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const ent of ents) {
        if (ent.name.startsWith('.') || ent.name.startsWith('_')) continue
        const full = path.join(dir, ent.name)
        const rel = prefix ? `${prefix}/${ent.name}` : ent.name
        try {
          const real = fs.realpathSync(full)
          if (real !== realRoot && !real.startsWith(realRoot + path.sep)) continue
        } catch { continue }
        if (ent.isDirectory()) { walk(full, rel); continue }
        if (!ent.isFile() || !ent.name.endsWith('.md')) continue
        try {
          const stat = fs.statSync(full)
          const head = fs.readFileSync(full, 'utf8').slice(0, 500)
          const title = head.match(/^#\s+(.+)$/m)?.[1]?.trim() || ent.name.replace(/\.md$/, '')
          pages.push({
            page: rel,
            title,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            updatedAt: new Date(stat.mtimeMs).toISOString(),
            stale: (now - stat.mtimeMs) > STALE_MS,
          })
        } catch { /* unreadable page skipped */ }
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
    return {
      page: clean,
      content,
      mtimeMs: stat.mtimeMs,
      updatedAt: new Date(stat.mtimeMs).toISOString(),
      stale: (Date.now() - stat.mtimeMs) > STALE_MS,
    }
  }

  const CORE_PAGES = new Set(['Home.md', 'MEMORY.md', 'memory_summary.md', 'PREFS.md'])

  function writePage(name, content) {
    const { name: clean, full } = resolveSafePage(name, { forWrite: true })
    if (typeof content !== 'string') throw httpError(400, 'content must be a string')
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf8')
    void commitIfDirty()
    return readPage(clean)
  }

  async function deletePage(name) {
    const { name: clean, full } = resolveSafePage(name)
    if (CORE_PAGES.has(clean)) throw httpError(403, `cannot delete protected wiki page: ${clean}`)
    if (!fs.existsSync(full)) throw httpError(404, 'wiki page not found')
    fs.unlinkSync(full)
    // Remove now-empty subdirectory inside wikiDir (never wikiDir itself)
    const dir = path.dirname(full)
    if (dir !== path.resolve(wikiDir)) {
      try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir) } catch {}
    }
    try { await ready; stmts.delDoc.run(clean); stmts.delMeta.run(clean) } catch {}
    await commitIfDirty({ force: true })
    return { ok: true, deleted: clean }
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
        stmts.insDoc.run(p.page, p.title, body)
        stmts.upsert.run(p.page, Math.floor(p.mtimeMs), p.size)
      } catch { /* unreadable page skipped */ }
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

  async function commitIfDirty({ force = false } = {}) {
    if (!force && Date.now() - lastCommitAt < 60_000) return { committed: false }
    if (!fs.existsSync(path.join(wikiDir, '.git'))) return { committed: false }
    lastCommitAt = Date.now()
    try {
      const { stdout } = await execFileAsync('git', ['status', '--porcelain', '-uall', '--', '*.md'], { cwd: wikiDir, timeout: 5000 })
      const changed = stdout.split('\n').filter(Boolean).map(l => {
        const raw = l.slice(3)
        const arrow = raw.indexOf(' -> ')
        return unquoteGitPath(arrow >= 0 ? raw.slice(arrow + 4) : raw)
      }).filter(Boolean)
      if (!changed.length) return { committed: false }
      await execFileAsync('git', ['add', '-A', '--', ...changed], { cwd: wikiDir, timeout: 5000 })
      const names = changed.map(f => path.basename(f, '.md')).slice(0, 5).join(', ')
      const subject = `wiki: update ${names}${changed.length > 5 ? ` (+${changed.length - 5})` : ''}`
      await execFileAsync('git', ['-c', 'user.name=Feather wiki', '-c', 'user.email=wiki@feather.local', 'commit', '-m', subject], { cwd: wikiDir, timeout: 5000 })
      return { committed: true, subject }
    } catch (err) {
      console.warn(`[wiki] git auto-commit failed: ${err.message}`)
      return { committed: false }
    }
  }

  return { listPages, readPage, writePage, deletePage, search, history, commitIfDirty }
}
