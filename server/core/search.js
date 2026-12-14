import fs from 'node:fs'
import path from 'node:path'
import { getAdapter } from '../harnesses/index.js'

const SCHEMA_VERSION = 1
const READ_CHUNK = 4 * 1024 * 1024
const MAX_TEXT_PER_MSG = 64 * 1024

async function loadSqlite() {
  const orig = process.emitWarning
  process.emitWarning = (w, ...rest) => {
    if (/SQLite is an experimental feature/.test(String(w?.message || w))) return
    return orig.call(process, w, ...rest)
  }
  try { return await import('node:sqlite') } finally { process.emitWarning = orig }
}

function messageText(msg) {
  if (!msg || !Array.isArray(msg.content)) return ''
  return msg.content.filter(b => b?.type === 'text' && b.text?.trim()).map(b => b.text.trim()).join('\n').slice(0, MAX_TEXT_PER_MSG)
}

export function buildMatchExpr(query) {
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

export function createSearchIndex({ dbPath }) {
  let db = null
  let stmts = null

  function initDb(handle) {
    handle.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    const version = handle.prepare('PRAGMA user_version').get().user_version
    if (version === SCHEMA_VERSION) return
    handle.exec(`
      DROP TABLE IF EXISTS files;
      DROP TABLE IF EXISTS messages;
      CREATE TABLE files (fpath TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent TEXT NOT NULL, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, indexed_bytes INTEGER NOT NULL);
      CREATE VIRTUAL TABLE messages USING fts5(text, fpath UNINDEXED, session_id UNINDEXED, uuid UNINDEXED, role UNINDEXED, ts_ms UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
  }

  const ready = (async () => {
    const { DatabaseSync } = await loadSqlite()
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    try {
      db = new DatabaseSync(dbPath)
      initDb(db)
    } catch (err) {
      if (dbPath === ':memory:') throw err
      for (const sfx of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + sfx) } catch {} }
      db = new DatabaseSync(dbPath)
      initDb(db)
    }
    stmts = {
      getFile: db.prepare('SELECT * FROM files WHERE fpath = ?'),
      allFiles: db.prepare('SELECT fpath FROM files'),
      upsertFile: db.prepare(`INSERT INTO files (fpath, session_id, agent, size, mtime_ms, indexed_bytes) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(fpath) DO UPDATE SET session_id=excluded.session_id, agent=excluded.agent, size=excluded.size, mtime_ms=excluded.mtime_ms, indexed_bytes=excluded.indexed_bytes`),
      delFile: db.prepare('DELETE FROM files WHERE fpath = ?'),
      delMsgs: db.prepare('DELETE FROM messages WHERE fpath = ?'),
      insMsg: db.prepare('INSERT INTO messages (text, fpath, session_id, uuid, role, ts_ms) VALUES (?, ?, ?, ?, ?, ?)'),
      search: db.prepare(`SELECT fpath, session_id, uuid, role, ts_ms, bm25(messages) AS rank, snippet(messages, 0, char(1), char(2), '…', 14) AS snippet FROM messages WHERE messages MATCH ? ORDER BY rank LIMIT ?`),
      begin: db.prepare('BEGIN'),
      commit: db.prepare('COMMIT'),
      rollback: db.prepare('ROLLBACK'),
    }
  })()

  async function readLines(fpath, from, size, adapter, onLine) {
    const fd = await fs.promises.open(fpath, 'r')
    try {
      let pos = from, consumed = from
      const buf = Buffer.allocUnsafe(READ_CHUNK)
      while (pos < size) {
        const { bytesRead } = await fd.read(buf, 0, Math.min(READ_CHUNK, size - pos), pos)
        if (!bytesRead) break
        const chunk = buf.subarray(0, bytesRead)
        // A multi-chunk record only needs to be materialized once. For
        // ignored records read just the header, even if it straddles a chunk.
        for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, nl + 1)) {
          const length = pos + nl - consumed
          const start = consumed
          consumed += length + 1
          if (!length) continue
          if (start >= pos) {
            const begin = start - pos
            if (length > 65536 && adapter.ignoreRecord?.(chunk.toString('utf8', begin, begin + 160))) continue
            onLine(chunk.toString('utf8', begin, nl))
            continue
          }
          if (length > 65536 && adapter.ignoreRecord) {
            const head = Buffer.allocUnsafe(160)
            const result = await fd.read(head, 0, head.length, start)
            if (result.bytesRead !== head.length) throw new Error('Transcript changed during search')
            if (adapter.ignoreRecord(head.toString('utf8'))) continue
          }
          const row = Buffer.allocUnsafe(length)
          const result = await fd.read(row, 0, length, start)
          if (result.bytesRead !== length) throw new Error('Transcript changed during search')
          onLine(row.toString('utf8'))
        }
        pos += bytesRead
      }
      return consumed
    } finally { await fd.close() }
  }

  async function sync(candidates) {
    await ready
    const seen = new Set()
    let indexedFiles = 0, indexedMessages = 0
    for (const c of candidates) {
      if (!c?.fpath) continue
      seen.add(c.fpath)
      const existing = stmts.getFile.get(c.fpath)
      const mtimeMs = Math.floor(c.mtimeMs || 0)
      if (existing && existing.size === c.size && existing.mtime_ms === mtimeMs && existing.agent === c.agent && existing.session_id === c.id) continue
      const adapter = getAdapter(c.agent)
      if (!adapter) continue
      const rewritten = !existing || existing.agent !== c.agent || c.size < existing.indexed_bytes
      const from = rewritten ? 0 : existing.indexed_bytes
      const rows = []
      try {
        const consumed = await readLines(c.fpath, from, c.size, adapter, line => {
          const msg = adapter.parseLine(line)
          if (!msg || msg.internal) return
          const text = messageText(msg)
          if (!text) return
          const ts = Date.parse(msg.timestamp)
          rows.push([text, c.fpath, c.id, String(msg.uuid || ''), msg.role, Number.isNaN(ts) ? 0 : ts])
        })
        stmts.begin.run()
        try {
          if (rewritten && existing) stmts.delMsgs.run(c.fpath)
          for (const r of rows) stmts.insMsg.run(...r)
          stmts.upsertFile.run(c.fpath, c.id, c.agent, c.size, mtimeMs, consumed)
          stmts.commit.run()
        } catch (err) { stmts.rollback.run(); throw err }
        indexedFiles++
        indexedMessages += rows.length
      } catch (err) {
        if (err.code === 'ENOENT') { stmts.delMsgs.run(c.fpath); stmts.delFile.run(c.fpath) }
        else console.warn('[search] transcript indexing failed:', c.id.slice(0, 8), err.message)
      }
    }
    for (const { fpath } of stmts.allFiles.all()) {
      if (!seen.has(fpath)) { stmts.delMsgs.run(fpath); stmts.delFile.run(fpath) }
    }
    return { indexedFiles, indexedMessages }
  }

  function search(query, limit = 500) {
    const results = new Map()
    if (!db) return results
    const expr = buildMatchExpr(query)
    if (!expr) return results
    let rows
    try { rows = stmts.search.all(expr, limit) } catch { return results }
    for (const r of rows) {
      const hit = results.get(r.session_id)
      if (hit) { hit.count++; continue }
      results.set(r.session_id, {
        sessionId: r.session_id,
        fpath: r.fpath,
        messageId: r.uuid || null,
        role: r.role,
        timestamp: r.ts_ms ? new Date(r.ts_ms).toISOString() : null,
        snippet: splitSnippet(r.snippet || ''),
        rank: r.rank,
        count: 1,
      })
    }
    return results
  }

  function close() { try { db?.close() } catch {}; db = null }

  return { ready, sync, search, close }
}
