import fs from 'node:fs'

const TAIL_CHUNK_BYTES = 1024 * 1024

export function readRange(fd, pos, len) {
  const chunk = Buffer.allocUnsafe(len)
  if (fs.readSync(fd, chunk, 0, len, pos) !== len) throw new Error('Transcript changed during read')
  return chunk
}

export function lastCompleteLineOffset(fd, size) {
  if (size === 0) return 0
  const lastByte = readRange(fd, size - 1, 1)
  if (lastByte[0] === 10) return size
  let pos = size
  while (pos > 0) {
    const len = Math.min(TAIL_CHUNK_BYTES, pos)
    const start = pos - len
    const chunk = readRange(fd, start, len)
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
  const isWorking = tailEvent.phase === 'commentary' || tailEvent.role === 'user' || hasToolUse || !hasText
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

export function chatMessage(msg, cursor, bytes) {
  if (bytes <= 4096 || !msg.content?.some(b => b.type === 'tool_result' && b.tool_use_id)) return msg
  return {
    ...msg,
    content: msg.content.map(b => b.type === 'tool_result' && b.tool_use_id
      ? { type: b.type, tool_use_id: b.tool_use_id, name: b.name, is_error: b.is_error, deferredCursor: cursor }
      : b),
  }
}

function pageEnd(fd, size, end) {
  if (end === undefined) return lastCompleteLineOffset(fd, size)
  const byte = Buffer.alloc(1)
  if (!Number.isSafeInteger(end) || end < 0 || end > size ||
      (end && (fs.readSync(fd, byte, 0, 1, end - 1) !== 1 || byte[0] !== 10))) {
    throw Object.assign(new Error('Invalid or expired transcript position'), { status: 409 })
  }
  return end
}

// A context snapshot can span hundreds of chunks. Keep only the offsets
// while looking for its beginning and never materialize an ignored record.
// The caller consumes the line synchronously before we reuse the buffer.
function* reverseLines(fd, cursor, adapter) {
  let pos = cursor - 1 // exclude the final newline
  let end = cursor
  const buffer = Buffer.allocUnsafe(Math.min(TAIL_CHUNK_BYTES, Math.max(0, pos)))
  while (pos > 0) {
    const len = Math.min(TAIL_CHUNK_BYTES, pos)
    pos -= len
    if (fs.readSync(fd, buffer, 0, len, pos) !== len) throw new Error('Transcript changed during read')
    const chunk = buffer.subarray(0, len)
    let right = len
    while (right > 0) {
      const nl = chunk.lastIndexOf(10, right - 1)
      if (nl < 0 && pos > 0) break
      const start = pos + nl + 1
      const length = end - 1 - start
      if (length > 0) {
        const part = chunk.subarray(nl + 1, right)
        const skip = length > 65536 && adapter.ignoreRecord?.(
          (part.length >= 160 ? part : readRange(fd, start, 160)).toString('utf8', 0, 160))
        if (!skip) yield { start, end, line: part.length === length ? part : readRange(fd, start, length) }
      }
      end = start
      right = nl
    }
  }
}

export function readLatestMessages(fpath, adapter, count = 100, before = 0, { compact = false, end } = {}) {
  if (!fpath || !fs.existsSync(fpath)) return { messages: [], hasMore: false, cursor: 0, nextBefore: 0, working: false, activeToolIntent: null }
  const limit = Math.max(1, count || 1)
  const skip = Math.max(0, before || 0)
  const reverse = []
  let tailEvent = null
  let hasMore = false
  let olderCursor = 0
  let cursor, mtimeMs
  const fd = fs.openSync(fpath, 'r')
  try {
    const stat = fs.fstatSync(fd)
    mtimeMs = Math.round(stat.mtimeMs)
    cursor = pageEnd(fd, stat.size, end)
    for (const row of reverseLines(fd, cursor, adapter)) {
      const parsed = adapter.parseLine(row.line.toString('utf8'))
      if (!parsed) continue
      const msg = compact ? chatMessage(parsed, row.end, row.end - row.start) : parsed
      tailEvent ??= msg
      if (msg.internal) continue
      if (reverse.length === limit + skip) { hasMore = true; break }
      olderCursor = row.start
      reverse.push(msg)
    }
  } finally { fs.closeSync(fd) }

  const messages = reverse.slice(skip).reverse()
  return {
    messages, hasMore, cursor, nextBefore: skip + messages.length,
    ...(compact ? { olderCursor } : {}),
    turnEnded: Boolean(tailEvent?.turnEnd),
    ...deriveWorkingFromTail(tailEvent, reverse, mtimeMs),
  }
}
