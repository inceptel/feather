import { readCompleteLines, drained } from './transcript-lines.js'
import fs from 'node:fs'
import path from 'node:path'
import { chatMessage, completeFileOffset, lastCompleteLineOffset } from './transcript.js'
export { completeFileOffset, lastCompleteLineOffset, readLatestMessages } from './transcript.js'

export function lastMessageMsFromFile(fpath, adapter, fallbackMs = 0) {
  try {
    const size = fs.statSync(fpath).size
    const fd = fs.openSync(fpath, 'r')
    try {
      let pos = size
      let remaining = Math.min(size, 4 * 1024 * 1024)
      let suffix = Buffer.alloc(0)
      while (pos > 0 && remaining > 0) {
        const len = Math.min(64 * 1024, pos, remaining)
        pos -= len
        remaining -= len
        const chunk = Buffer.allocUnsafe(len)
        fs.readSync(fd, chunk, 0, len, pos)
        const data = suffix.length ? Buffer.concat([chunk, suffix]) : chunk
        let end = data.length
        while (end > 0) {
          const nl = data.lastIndexOf(10, end - 1)
          if (nl < 0) break
          const raw = data.subarray(nl + 1, end).toString('utf8')
          end = nl
          if (!raw) continue
          try {
            const ts = adapter.messageTimestampMs(JSON.parse(raw))
            if (ts) return ts
          } catch {}
        }
        suffix = Buffer.from(data.subarray(0, end))
      }
      if (pos === 0 && suffix.length) {
        try { const ts = adapter.messageTimestampMs(JSON.parse(suffix.toString('utf8'))); if (ts) return ts } catch {}
      }
    } finally { fs.closeSync(fd) }
  } catch {}
  return fallbackMs
}

export function createStreamHub({ resolveAdapter, resolvePath, onMessage = () => {} }) {
  const sseClients = new Map()      // sessionId -> Set<res>
  const globalClients = new Set()   // Set<res> for inbox/session-list updates
  const fileOffsets = new Map()     // sessionId -> byte offset
  const watchedDirs = new Map()     // dirPath -> Map<filename, sessionId>
  const dirWatchers = new Map()     // dirPath -> FSWatcher
  const lastAssistantText = new Map() // sessionId -> latest assistant text (for Codex task_complete)

  const boundSseErrors = new WeakSet()
  const compactClients = new WeakSet()

  function writeSse(res, chunk, cleanupSet) {
    if (!res || res.writableEnded || res.destroyed) { cleanupSet?.delete(res); return false }
    if (!boundSseErrors.has(res)) {
      boundSseErrors.add(res)
      res.on?.('error', () => cleanupSet?.delete(res))
    }
    try { res.write(chunk); return true }
    catch { cleanupSet?.delete(res); return false }
  }

  function broadcastSession(sessionId, event, data, id = null, bytes = 0) {
    const clients = sseClients.get(sessionId)
    if (!clients?.size) return
    const encode = payload => `${id != null ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
    let full, compact
    for (const res of clients) {
      const chunk = event === 'message' && compactClients.has(res)
        ? (compact ??= encode(chatMessage(data, id, bytes)))
        : (full ??= encode(data))
      writeSse(res, chunk, clients)
    }
  }

  function broadcastGlobal(event, data) {
    if (!globalClients.size) return
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of globalClients) writeSse(res, chunk, globalClients)
  }

  function extractText(msg) {
    return (msg?.content || []).filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n').trim()
  }

  const draining = new Map()        // sessionId -> { nextPath, promise }

  // Appends for one chat are read in order, one drain at a time. A change that
  // arrives during a drain runs right after it.
  function processFile(fpath, sessionId) {
    if (!fpath.endsWith('.jsonl')) return Promise.resolve()
    const running = draining.get(sessionId)
    if (running) { running.nextPath = fpath; return running.promise }
    const job = { nextPath: fpath, promise: null }
    draining.set(sessionId, job)
    job.promise = (async () => {
      while (job.nextPath) {
        const next = job.nextPath
        job.nextPath = null
        await drainAppend(next, sessionId, job)
      }
    })().catch(err => {
      if (err.code !== 'ENOENT') console.warn(`[stream] read failed for ${sessionId.slice(0, 8)}: ${err.message}`)
    }).finally(() => draining.delete(sessionId))
    return job.promise
  }

  async function drainAppend(fpath, sessionId, job) {
    const adapter = resolveAdapter(sessionId)
    if (!adapter) return
    let expected = fileOffsets.get(sessionId)
    let start = expected ?? 0
    const stat = await fs.promises.stat(fpath)
    if (stat.size < start) start = 0 // handle file truncation/rewrite
    if (stat.size <= start) return
    for await (const { line, offset } of readCompleteLines(fpath, start, stat.size)) {
      // resetOffset or forgetSession ran during the drain: start again from the new offset.
      if (fileOffsets.get(sessionId) !== expected) { job.nextPath = fpath; return }
      const bytes = offset - start
      start = offset
      expected = offset
      fileOffsets.set(sessionId, offset)
      if (!line || (bytes > 65536 && adapter.ignoreRecord?.(line.slice(0,160)))) continue
      let msg = null
      try { msg = adapter.parseLine(line) } catch (err) { console.warn(`[stream] parseLine error (${sessionId.slice(0, 8)}): ${err.message}`); continue }
      if (!msg) continue
      if (msg.role === 'assistant' && !msg.internal) {
        const t = extractText(msg)
        if (t) lastAssistantText.set(sessionId, t)
      }
      if (!msg.internal) broadcastSession(sessionId, 'message', msg, offset, bytes)
      else if (msg.turnEnd) broadcastSession(sessionId, 'turn_end', { uuid: msg.uuid, timestamp: msg.timestamp }, offset)
      const finalText = msg.lastText || extractText(msg) || lastAssistantText.get(sessionId) || ''
      try { onMessage(sessionId, msg, finalText) }
      catch (err) { console.warn(`[stream] onMessage error (${sessionId.slice(0, 8)}): ${err.message}`) }
    }
  }

  function watchTranscript(fpath, sessionId, { fromEnd = false } = {}) {
    if (!fpath) return
    if (fromEnd && !fileOffsets.has(sessionId)) {
      try { fileOffsets.set(sessionId, completeFileOffset(fpath)) }
      catch (err) {
        if (err.code !== 'ENOENT') console.warn('[stream] could not initialize watch position:', err.message)
        fileOffsets.set(sessionId, 0)
      }
    }
    const dir = path.dirname(fpath)
    const file = path.basename(fpath)
    if (!watchedDirs.has(dir)) {
      watchedDirs.set(dir, new Map())
      try {
        const watcher = fs.watch(dir, (_ev, fn) => {
          if (!fn) return
          const sid = watchedDirs.get(dir)?.get(fn)
          if (sid) processFile(path.join(dir, fn), sid)
        })
        watcher.on('error', err => console.warn(`[stream] watcher error on ${dir}: ${err.message}`))
        watcher.unref?.()
        dirWatchers.set(dir, watcher)
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`[stream] could not watch ${dir}: ${err.message}`)
      }
    }
    watchedDirs.get(dir).set(file, sessionId)
  }

  // Send the client what it missed since its cursor. It loops until the file
  // has no more complete lines, so the client can join the live set with no gap.
  async function replay(res, clients, fpath, adapter, cursor) {
    for (;;) {
      const end = completeFileOffset(fpath)
      const compact = compactClients.has(res)
      if (compact && (end < cursor || end - cursor > 8 * 1024 * 1024)) {
        writeSse(res, 'event: resync\ndata: {}\n\n', clients)
        return
      }
      if (end <= cursor) return
      let previous = cursor
      for await (const { line, offset } of readCompleteLines(fpath, cursor, end)) {
        const bytes = offset - previous
        previous = offset
        if (!line || (bytes > 65536 && adapter.ignoreRecord?.(line.slice(0,160)))) continue
        let msg = null
        try { msg = adapter.parseLine(line) } catch (err) { console.warn(`[stream] replay parseLine error: ${err.message}`) }
        if (!msg) continue
        let ok = true
        if (!msg.internal) ok = writeSse(res, `id: ${offset}\nevent: message\ndata: ${JSON.stringify(compact ? chatMessage(msg, offset, bytes) : msg)}\n\n`, clients)
        else if (msg.turnEnd) ok = writeSse(res, `id: ${offset}\nevent: turn_end\ndata: ${JSON.stringify({ uuid: msg.uuid, timestamp: msg.timestamp })}\n\n`, clients)
        if (!ok) return
        await drained(res)
      }
      cursor = end
    }
  }

  function handleSessionSse(req, res) {
    const sid = req.params.id
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    if (!sseClients.has(sid)) sseClients.set(sid, new Set())
    const clients = sseClients.get(sid)
    const compact = req.query.view === 'chat'
    if (compact) compactClients.add(res)

    const fpath = resolvePath(sid)
    if (fpath) watchTranscript(fpath, sid, { fromEnd: true })

    // Prefer Last-Event-ID header over query param (browser reconnect sends updated header).
    // Distinguish explicit cursor (including 0) from omitted cursor (legacy clients: no replay).
    const rawHeader = req.headers['last-event-id']
    const rawQuery = req.query.lastEventId
    const rawCursor = rawHeader !== undefined && String(rawHeader).trim() !== ''
      ? String(rawHeader).trim()
      : (rawQuery !== undefined && String(rawQuery).trim() !== '' ? String(rawQuery).trim() : null)
    const hasCursor = rawCursor !== null
    // On a first subscription there is no replay cursor. The browser may
    // have read history before this socket reached us, especially on mobile.
    const connected = {}
    if (compact && !hasCursor && fpath) {
      try { connected.cursor = completeFileOffset(fpath) }
      catch (err) { if (err.code !== 'ENOENT') console.warn('[stream] could not read initial position:', err.message) }
    }
    writeSse(res, `event: connected\ndata: ${JSON.stringify(connected)}\n\n`, clients)
    const parsedCursor = hasCursor ? parseInt(rawCursor, 10) : NaN
    const lastId = Number.isFinite(parsedCursor) && parsedCursor >= 0 ? parsedCursor : -1
    const adapter = resolveAdapter(sid)

    let hb = null
    let closed = false
    res.on('close', () => { closed = true; clearInterval(hb); clients.delete(res) })
    // The client joins the live set only after its replay, so live messages
    // cannot arrive ahead of older ones.
    const join = () => {
      if (closed || res.destroyed) return
      clients.add(res)
      hb = setInterval(() => { if (!writeSse(res, 'event: heartbeat\ndata: {}\n\n', clients)) clearInterval(hb) }, 15_000)
      hb.unref?.()
    }
    if (hasCursor && lastId >= 0 && fpath && adapter) {
      return replay(res, clients, fpath, adapter, lastId)
        .catch(err => {
          if (err.code !== 'ENOENT') console.warn('[stream] replay failed:',err.message)
          if (compact) writeSse(res, 'event: resync\ndata: {}\n\n', clients)
        })
        .finally(join)
    } else join()
  }

  function handleGlobalSse(_req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    globalClients.add(res)
    writeSse(res, 'event: connected\ndata: {}\n\n', globalClients)
    const hb = setInterval(() => { if (!writeSse(res, 'event: heartbeat\ndata: {}\n\n', globalClients)) clearInterval(hb) }, 15_000)
    hb.unref?.()
    res.on('close', () => { clearInterval(hb); globalClients.delete(res) })
  }

  function forgetSession(sid) {
    fileOffsets.delete(sid)
    lastAssistantText.delete(sid)
    for (const fileMap of watchedDirs.values()) {
      for (const [fn, id] of fileMap.entries()) {
        if (id === sid) fileMap.delete(fn)
      }
    }
  }

  function closeAll() {
    for (const w of dirWatchers.values()) { try { w.close() } catch {} }
    dirWatchers.clear()
    watchedDirs.clear()
  }

  function hasSessionClients(sid) {
    return (sseClients.get(sid)?.size || 0) > 0
  }

  return {
    watchTranscript, processFile, broadcastSession, broadcastGlobal,
    handleSessionSse, handleGlobalSse, hasSessionClients,
    resetOffset: (sid, offset = 0) => fileOffsets.set(sid, offset),
    forgetSession,
    closeAll,
  }
}
