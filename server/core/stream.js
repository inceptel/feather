import fs from 'node:fs'
import path from 'node:path'
import { readCompleteLines, drained } from './transcript-lines.js'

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

function extractToolIntent(msg) {
  for (let i = (msg?.content?.length || 0) - 1; i >= 0; i--) {
    const b = msg.content[i]
    if (b?.type === 'tool_use') {
      const intent = typeof b.intent === 'string' && b.intent.trim()
        ? b.intent.trim()
        : (typeof b.input?.i === 'string' && b.input.i.trim()
            ? b.input.i.trim()
            : (typeof b.input?.toolSummary === 'string' && b.input.toolSummary.trim() ? b.input.toolSummary.trim() : ''))
      return intent || b.name || null
    }
  }
  return null
}

function parseEventTs(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) return ts > 1e12 ? ts : ts * 1000
  if (typeof ts === 'string' && ts.trim()) {
    const ms = Date.parse(ts)
    if (Number.isFinite(ms) && ms > 0) return ms
  }
  return null
}

function deriveWorkingFromTail(tailEvent, reverseVisible, fallbackMs = null) {
  if (!tailEvent) return { working: false, activeToolIntent: null, workingSince: null }
  if (tailEvent.turnEnd) return { working: false, activeToolIntent: null, workingSince: null }
  const blocks = Array.isArray(tailEvent.content) ? tailEvent.content : []
  const hasToolUse = blocks.some(b => b?.type === 'tool_use')
  const hasText = blocks.some(b => b?.type === 'text' && b.text?.trim())
  const isWorking = tailEvent.role === 'user' || hasToolUse || !hasText
  if (!isWorking) return { working: false, activeToolIntent: null, workingSince: null }
  let activeToolIntent = extractToolIntent(tailEvent)
  let workingSince = parseEventTs(tailEvent.timestamp)
  for (const m of reverseVisible) {
    const isHumanPrompt = m.role === 'user' && !(m.content || []).some(b => b.type === 'tool_result')
    if (!activeToolIntent && !isHumanPrompt) {
      activeToolIntent = extractToolIntent(m)
    }
    if (isHumanPrompt) {
      workingSince = parseEventTs(m.timestamp) || workingSince
      break
    }
  }
  return { working: true, activeToolIntent, workingSince: workingSince || fallbackMs || null }
}

export function readLatestMessages(fpath, adapter, count = 100, before = 0) {
  if (!fpath || !fs.existsSync(fpath)) return { messages: [], hasMore: false, cursor: 0, nextBefore: 0, working: false, activeToolIntent: null, workingSince: null }
  const wanted = Math.max(1, count) + Math.max(0, before)
  const reverse = []
  let tailEvent = null
  const fd = fs.openSync(fpath, 'r')
  const stat = fs.fstatSync(fd)
  const cursor = lastCompleteLineOffset(fd, stat.size)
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
      while (end > 0 && reverse.length <= wanted) {
        const nl = data.lastIndexOf(10, end - 1)
        if (nl < 0) break
        const line = data.subarray(nl + 1, end)
        end = nl
        if (!line.length) continue
        const msg = adapter.parseLine(line.toString('utf8'))
        if (!msg) continue
        if (!tailEvent) tailEvent = msg
        if (!msg.internal) reverse.push(msg)
      }
      suffix = Buffer.from(data.subarray(0, end))
    }
    if (pos === 0 && reverse.length <= wanted && suffix.length) {
      const msg = adapter.parseLine(suffix.toString('utf8'))
      if (msg) {
        if (!tailEvent) tailEvent = msg
        if (!msg.internal) reverse.push(msg)
      }
    }
  } finally { fs.closeSync(fd) }

  const all = reverse.slice(0, wanted).reverse()
  const sliceEnd = Math.max(0, all.length - Math.max(0, before))
  const sliceStart = Math.max(0, sliceEnd - Math.max(1, count))
  const { working, activeToolIntent, workingSince } = deriveWorkingFromTail(tailEvent, reverse, Math.round(stat.mtimeMs))
  return {
    messages: all.slice(sliceStart, sliceEnd),
    hasMore: reverse.length > wanted || sliceStart > 0,
    cursor,
    nextBefore: Math.max(0, before) + (sliceEnd - sliceStart),
    working,
    turnEnded: Boolean(tailEvent?.turnEnd), // the transcript ends on a finished turn
    activeToolIntent,
    workingSince,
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
  const dirWatchers = new Map()     // dirPath -> FSWatcher
  const lastAssistantText = new Map() // sessionId -> latest assistant text (for Codex task_complete)

  const boundSseErrors = new WeakSet()

  function writeSse(res, chunk, cleanupSet) {
    if (!res || res.writableEnded || res.destroyed) { cleanupSet?.delete(res); return false }
    if (!boundSseErrors.has(res)) {
      boundSseErrors.add(res)
      res.on?.('error', () => cleanupSet?.delete(res))
    }
    try { res.write(chunk); return true }
    catch { cleanupSet?.delete(res); return false }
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
      expected = offset
      fileOffsets.set(sessionId, offset)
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
      if (end <= cursor) return
      for await (const { line, offset } of readCompleteLines(fpath, cursor, end)) {
        if (!line) continue
        let msg = null
        try { msg = adapter.parseLine(line) } catch (err) { console.warn(`[stream] replay parseLine error: ${err.message}`) }
        if (!msg) continue
        let ok = true
        if (!msg.internal) ok = writeSse(res, `id: ${offset}\nevent: message\ndata: ${JSON.stringify(msg)}\n\n`, clients)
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
    writeSse(res, 'event: connected\ndata: {}\n\n', clients)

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
      hb = setInterval(() => { if (!writeSse(res, 'event: heartbeat\ndata: {}\n\n', clients)) clearInterval(hb) }, 10_000)
      hb.unref?.()
    }
    if (hasCursor && lastId >= 0 && fpath && adapter) {
      replay(res, clients, fpath, adapter, lastId)
        .catch(err => { if (err.code !== 'ENOENT') console.warn(`[stream] replay failed: ${err.message}`) })
        .finally(join)
    } else join()
  }

  function handleGlobalSse(_req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    globalClients.add(res)
    writeSse(res, 'event: connected\ndata: {}\n\n', globalClients)
    const hb = setInterval(() => { if (!writeSse(res, 'event: heartbeat\ndata: {}\n\n', globalClients)) clearInterval(hb) }, 10_000)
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
