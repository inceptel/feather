import fs from 'node:fs'
import path from 'node:path'

const TAIL_CHUNK_BYTES = 1024 * 1024

export function lastCompleteLineOffset(fd, size) {
  if (size === 0) return 0
  const lastByte = Buffer.allocUnsafe(1)
  fs.readSync(fd, lastByte, 0, 1, size - 1)
  if (lastByte[0] === 10) return size
  let pos = size
  while (pos > 0) {
    const len = Math.min(TAIL_CHUNK_BYTES, pos)
    const start = pos - len
    const chunk = Buffer.allocUnsafe(len)
    fs.readSync(fd, chunk, 0, len, start)
    const nl = chunk.lastIndexOf(10)
    if (nl >= 0) return start + nl + 1
    pos = start
  }
  return 0
}

export function completeFileOffset(fpath) {
  const fd = fs.openSync(fpath, 'r')
  try { return lastCompleteLineOffset(fd, fs.fstatSync(fd).size) }
  finally { fs.closeSync(fd) }
}

export function readLatestMessages(fpath, adapter, count = 100, before = 0) {
  if (!fpath || !fs.existsSync(fpath)) return { messages: [], hasMore: false, cursor: 0, nextBefore: 0 }
  const wanted = Math.max(1, count) + Math.max(0, before)
  const reverse = []
  const fd = fs.openSync(fpath, 'r')
  const cursor = lastCompleteLineOffset(fd, fs.fstatSync(fd).size)
  let pos = cursor
  let suffix = Buffer.alloc(0)
  try {
    while (pos > 0 && reverse.length <= wanted) {
      const len = Math.min(TAIL_CHUNK_BYTES, pos)
      pos -= len
      const chunk = Buffer.allocUnsafe(len)
      fs.readSync(fd, chunk, 0, len, pos)
      const data = suffix.length ? Buffer.concat([chunk, suffix]) : chunk
      let end = data.length
      while (reverse.length <= wanted) {
        const nl = data.lastIndexOf(10, end - 1)
        if (nl < 0) break
        const line = data.subarray(nl + 1, end)
        end = nl
        if (!line.length) continue
        const msg = adapter.parseLine(line.toString('utf8'))
        if (msg && !msg.internal) reverse.push(msg)
      }
      suffix = Buffer.from(data.subarray(0, end))
    }
    if (pos === 0 && reverse.length <= wanted && suffix.length) {
      const msg = adapter.parseLine(suffix.toString('utf8'))
      if (msg && !msg.internal) reverse.push(msg)
    }
  } finally { fs.closeSync(fd) }

  const all = reverse.slice(0, wanted).reverse()
  const sliceEnd = Math.max(0, all.length - Math.max(0, before))
  const sliceStart = Math.max(0, sliceEnd - Math.max(1, count))
  return {
    messages: all.slice(sliceStart, sliceEnd),
    hasMore: reverse.length > wanted || sliceStart > 0,
    cursor,
    nextBefore: Math.max(0, before) + (sliceEnd - sliceStart),
  }
}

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
  const lastAssistantText = new Map() // sessionId -> latest assistant text (for Codex task_complete)

  function writeSse(res, chunk, cleanupSet) {
    try { res.write(chunk); return true }
    catch { cleanupSet.delete(res); return false }
  }

  function broadcastSession(sessionId, event, data, id = null) {
    const clients = sseClients.get(sessionId)
    if (!clients?.size) return
    const chunk = `${id != null ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of clients) writeSse(res, chunk, clients)
  }

  function broadcastGlobal(event, data) {
    if (!globalClients.size) return
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of globalClients) writeSse(res, chunk, globalClients)
  }

  function extractText(msg) {
    return (msg?.content || []).filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n').trim()
  }

  function processFile(fpath, sessionId) {
    if (!fpath.endsWith('.jsonl')) return
    try {
      const adapter = resolveAdapter(sessionId)
      if (!adapter) return
      let currentOffset = fileOffsets.get(sessionId) ?? 0
      const stat = fs.statSync(fpath)
      if (stat.size < currentOffset) currentOffset = 0 // handle file truncation/rewrite
      if (stat.size <= currentOffset) return
      const fd = fs.openSync(fpath, 'r')
      const buf = Buffer.alloc(stat.size - currentOffset)
      fs.readSync(fd, buf, 0, buf.length, currentOffset)
      fs.closeSync(fd)
      const lastNl = buf.lastIndexOf(10)
      if (lastNl < 0) return
      const complete = buf.subarray(0, lastNl + 1)
      let start = 0
      while (start < complete.length) {
        const nl = complete.indexOf(10, start)
        const line = complete.subarray(start, nl).toString('utf8')
        const offset = currentOffset + nl + 1
        start = nl + 1
        if (!line) continue
        let msg = null
        try { msg = adapter.parseLine(line) } catch (err) { console.warn(`[stream] parseLine error (${sessionId.slice(0, 8)}): ${err.message}`); continue }
        if (!msg) continue
        if (msg.role === 'assistant' && !msg.internal) {
          const t = extractText(msg)
          if (t) lastAssistantText.set(sessionId, t)
        }
        if (!msg.internal) broadcastSession(sessionId, 'message', msg, offset)
        else if (msg.turnEnd) broadcastSession(sessionId, 'turn_end', { uuid: msg.uuid, timestamp: msg.timestamp }, offset)
        const finalText = msg.lastText || extractText(msg) || lastAssistantText.get(sessionId) || ''
        try { onMessage(sessionId, msg, finalText) }
        catch (err) { console.warn(`[stream] onMessage error (${sessionId.slice(0, 8)}): ${err.message}`) }
      }
      fileOffsets.set(sessionId, currentOffset + complete.length)
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[stream] read failed for ${sessionId.slice(0, 8)}: ${err.message}`)
    }
  }

  function watchTranscript(fpath, sessionId, { fromEnd = false } = {}) {
    if (!fpath) return
    if (fromEnd && !fileOffsets.has(sessionId)) {
      try { fileOffsets.set(sessionId, completeFileOffset(fpath)) } catch { fileOffsets.set(sessionId, 0) }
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
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`[stream] could not watch ${dir}: ${err.message}`)
      }
    }
    watchedDirs.get(dir).set(file, sessionId)
  }

  function handleSessionSse(req, res) {
    const sid = req.params.id
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    if (!sseClients.has(sid)) sseClients.set(sid, new Set())
    const clients = sseClients.get(sid)
    clients.add(res)
    writeSse(res, 'event: connected\ndata: {}\n\n', clients)

    const fpath = resolvePath(sid)
    if (fpath) watchTranscript(fpath, sid, { fromEnd: true })

    const lastId = parseInt(req.query.lastEventId || req.headers['last-event-id'] || '0', 10)
    const adapter = resolveAdapter(sid)
    if (lastId > 0 && fpath && adapter) {
      try {
        const stat = fs.statSync(fpath)
        if (stat.size > lastId) {
          const fd = fs.openSync(fpath, 'r')
          const replayEnd = lastCompleteLineOffset(fd, stat.size)
          if (replayEnd > lastId) {
            const buf = Buffer.alloc(replayEnd - lastId)
            fs.readSync(fd, buf, 0, buf.length, lastId)
            let start = 0
            while (start < buf.length) {
              const nl = buf.indexOf(10, start)
              const line = buf.subarray(start, nl).toString('utf8')
              const offset = lastId + nl + 1
              start = nl + 1
              const msg = line ? adapter.parseLine(line) : null
              if (msg && !msg.internal) writeSse(res, `id: ${offset}\nevent: message\ndata: ${JSON.stringify(msg)}\n\n`, clients)
            }
          }
          fs.closeSync(fd)
        }
      } catch (err) { if (err.code !== 'ENOENT') console.warn(`[stream] replay failed: ${err.message}`) }
    }

    const hb = setInterval(() => { if (!writeSse(res, 'event: heartbeat\ndata: {}\n\n', clients)) clearInterval(hb) }, 15_000)
    res.on('close', () => { clearInterval(hb); clients.delete(res) })
  }

  function handleGlobalSse(_req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    globalClients.add(res)
    writeSse(res, 'event: connected\ndata: {}\n\n', globalClients)
    const hb = setInterval(() => { if (!writeSse(res, 'event: heartbeat\ndata: {}\n\n', globalClients)) clearInterval(hb) }, 15_000)
    res.on('close', () => { clearInterval(hb); globalClients.delete(res) })
  }

  return {
    watchTranscript, processFile, broadcastSession, broadcastGlobal,
    handleSessionSse, handleGlobalSse,
    resetOffset: (sid, offset = 0) => fileOffsets.set(sid, offset),
    forgetSession: (sid) => { fileOffsets.delete(sid); lastAssistantText.delete(sid) },
  }
}
