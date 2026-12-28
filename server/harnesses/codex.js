import fs from 'node:fs'
import path from 'node:path'
import { completedCodexJob } from './codex-job.js'
import { launchInTmux, shellQuote } from '../tmux.js'
import { isBootstrapPrompt, sanitizeModel } from './common.js'
import { prepareCodexMessage, prepareScheduledCodex } from './codex-input.js'

const CODEX_HEAD_BYTES = 256 * 1024
const CODEX_META_PREFIXES = [
  '<environment_context>',
  '<permissions instructions>',
  '<skills_instructions>',
  '<user_instructions>',
  '# AGENTS.md instructions for ',
  '<recommended_plugins>',
]
const FEATHER_IDENTITY_RE = /\[Feather chat ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i

function ensureCodexTrust(cwd, home) {
  if (!cwd) return
  const cfg = path.join(home, '.codex/config.toml')
  let body = ''
  try { body = fs.readFileSync(cfg, 'utf8') } catch {}
  const header = `[projects."${cwd}"]`
  if (body.includes(header)) return
  try { fs.appendFileSync(cfg, `\n${header}\ntrust_level = "trusted"\n`) }
  catch (e) { console.warn(`[codex] could not write trust for ${cwd}: ${e.message}`) }
}

function extractRolloutUuid(filename) {
  const m = filename.match(/-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/)
  return m ? m[1] : null
}

export function listCodexFiles(config) {
  const root = config.harness.codexSessionsDir
  const out = []
  if (!fs.existsSync(root)) return out
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) stack.push(full)
      else if (ent.isFile() && ent.name.startsWith('rollout-') && ent.name.endsWith('.jsonl')) {
        const uuid = extractRolloutUuid(ent.name)
        if (!uuid) continue
        try {
          const stat = fs.statSync(full)
          out.push({ uuid, fpath: full, mtimeMs: stat.mtimeMs, size: stat.size })
        } catch {}
      }
    }
  }
  return out
}

function codexExtractText(arr) {
  if (!Array.isArray(arr)) return ''
  return arr
    .filter(b => b && (b.type === 'input_text' || b.type === 'output_text' || b.type === 'summary_text') && b.text)
    .map(b => b.text).join('\n').trim()
}

function parseArgs(raw) {
  if (raw == null) return {}
  if (typeof raw === 'object') return raw
  try { return JSON.parse(raw) } catch { return { raw } }
}

function extractSessionMeta(buf) {
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue
    try {
      const d = JSON.parse(line)
      if (d.type === 'session_meta' && d.payload) {
        return {
          cwd: d.payload.cwd || '',
          source: d.payload.source ?? null,
          originator: typeof d.payload.originator === 'string' ? d.payload.originator : '',
          parentThreadId: d.payload.parent_thread_id || null,
        }
      }
      if (d.type === 'turn_context' && d.payload?.cwd) {
        return { cwd: d.payload.cwd, source: null, originator: '', parentThreadId: null }
      }
    } catch {}
  }
  return { cwd: '', source: null, originator: '', parentThreadId: null }
}

function extractCwd(buf) {
  return extractSessionMeta(buf).cwd
}

function deriveSubcallRole(title) {
  const t = String(title || '')
  if (/\bastra\b/i.test(t)) return 'astra'
  if (/\bcouncil\b/i.test(t)) return 'council'
  if (/\breview(?:er)?\b/i.test(t)) return 'reviewer'
  return 'codex'
}

function extractTitle(buf) {
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue
    try {
      const d = JSON.parse(line)
      if (d.type !== 'response_item' || d.payload?.type !== 'message' || d.payload.role !== 'user') continue
      const text = codexExtractText(d.payload.content)
      if (!text || CODEX_META_PREFIXES.some(p => text.startsWith(p))) continue
      const clean = text.replace(/\[Attached (?:image|file): [^\]]+\]\s*(?:\([^)]*\))?/g, '').trim()
      if (clean && !isBootstrapPrompt(clean)) return clean.slice(0, 200)
    } catch {}
  }
  return null
}

function findCodexPath(sessionId, entry, config) {
  const uuid = entry?.externalId || entry?.codexUuid || sessionId
  const hit = listCodexFiles(config).find(f => f.uuid === uuid)
  return hit ? hit.fpath : null
}

export function extractCodexDeveloperIdentity(buf) {
  const str = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '')
  for (const line of str.split('\n')) {
    if (!line || !line.includes('developer')) continue
    try {
      const d = JSON.parse(line)
      if (d.type !== 'response_item' || d.payload?.type !== 'message' || d.payload.role !== 'developer') continue
      const text = codexExtractText(d.payload.content)
      const m = FEATHER_IDENTITY_RE.exec(text)
      if (m) return m[1]
    } catch {}
  }
  return null
}

function readHeadBytes(fpath) {
  const fd = fs.openSync(fpath, 'r')
  try {
    const buf = Buffer.alloc(Math.min(CODEX_HEAD_BYTES, fs.fstatSync(fd).size))
    fs.readSync(fd, buf, 0, buf.length, 0)
    return buf
  } finally {
    fs.closeSync(fd)
  }
}

// A terminal may predate the first prompt by days. Only its exact developer
// identity can link a transcript. Never guess by folder or modification time.
export function matchCodexRolloutByIdentity(files, id, readHead = readHeadBytes, cache = null) {
  let hit = null
  for (const f of files) {
    if (f.size === 0) continue
    let row = cache?.get(f.fpath)
    if (!row || row.size !== f.size || row.mtimeMs !== f.mtimeMs) {
      try {
        row = { size: f.size, mtimeMs: f.mtimeMs, id: extractCodexDeveloperIdentity(readHead(f.fpath)) }
        cache?.set(f.fpath, row)
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('[codex] identity read failed:', error.message)
        return null
      }
    }
    if (!row.id || row.id.toLowerCase() !== String(id).toLowerCase()) continue
    if (hit) return null
    hit = f
  }
  return hit
}

// Only cache identities between scans. File heads may contain private messages.
const identities = new Map()
function recoverTranscript(id, meta, config) {
  const entry = meta[id]
  if (!entry?.ownedByV3 || entry.archived || entry.externalId || entry.codexUuid) return null
  const files = listCodexFiles(config)
  const paths = new Set(files.map(f => f.fpath))
  for (const key of identities.keys()) if (!paths.has(key)) identities.delete(key)
  const hit = matchCodexRolloutByIdentity(files, id, readHeadBytes, identities)
  if (!hit || Object.entries(meta).some(([key, other]) => key !== id && (
    key === hit.uuid || (other.agent === 'codex' && (other.externalId || other.codexUuid) === hit.uuid)
  ))) return null
  return { externalId: hit.uuid, fpath: hit.fpath }
}

export default {
  id: 'codex',
  binary: 'codex',
  label: 'Codex',
  color: '#c084fc',
  capabilities: { tmux: true, streaming: false, modelFlag: true },
  headBytes: CODEX_HEAD_BYTES,
  prepareMessage: prepareCodexMessage,
  prepareScheduled: prepareScheduledCodex,
  completedJob: completedCodexJob,
  recoverTranscript,

  transcriptPath(sessionId, entry, config) {
    return findCodexPath(sessionId, entry, config)
  },

  spawn({ id, cwd, model, systemPrompt, bridgeEnv, config }) {
    ensureCodexTrust(cwd, config.home)
    const m = sanitizeModel(model)
    const devFlag = systemPrompt ? `-c ${shellQuote(`developer_instructions=${JSON.stringify(systemPrompt)}`)}` : ''
    const args = [
      'codex',
      '-c check_for_update_on_startup=false',
      m ? `-m ${shellQuote(m)}` : '',
      devFlag,
      '--dangerously-bypass-approvals-and-sandbox',
    ].filter(Boolean).join(' ')
    launchInTmux(id, `${bridgeEnv} ${args}`.trim(), cwd || config.home, { home: config.home })
  },

  resume({ id, entry, cwd, model, systemPrompt, bridgeEnv, config }) {
    const uuid = entry?.externalId || entry?.codexUuid || id
    const fpath = findCodexPath(id, entry, config)
    let sessionCwd = cwd
    if (!sessionCwd && fpath) {
      try { sessionCwd = extractCwd(fs.readFileSync(fpath).subarray(0, CODEX_HEAD_BYTES)) } catch {}
    }
    sessionCwd = sessionCwd || config.home
    ensureCodexTrust(sessionCwd, config.home)
    const m = sanitizeModel(model)
    const devFlag = systemPrompt ? `-c ${shellQuote(`developer_instructions=${JSON.stringify(systemPrompt)}`)}` : ''
    const args = [
      'codex',
      '-c check_for_update_on_startup=false',
      m ? `-m ${shellQuote(m)}` : '',
      devFlag,
      `resume ${shellQuote(uuid)}`,
      `--cd ${shellQuote(sessionCwd)}`,
      '--dangerously-bypass-approvals-and-sandbox',
    ].filter(Boolean).join(' ')
    launchInTmux(id, `${bridgeEnv} ${args}`.trim(), sessionCwd, { home: config.home })
  },

  // A context snapshot can reproduce the entire conversation, including
  // embedded images. It is never a message. Match only a top-level record
  // tag in a known envelope. Unknown formats still go through parseLine.
  ignoreRecord(prefix) {
    return /^\{(?:"timestamp":"[\d.TZ:+-]+",)?(?:"ordinal":\d+,)?"type":"compacted",/.test(prefix)
  },

  parseLine(line) {
    try {
      const d = JSON.parse(line)
      const ts = d.timestamp
      // Progress remains visible until an actual completion or interruption.
      const aborted = ['turn_aborted','task_aborted'].includes(d.payload?.type)
      if (d.type === 'event_msg' && (aborted || d.payload?.type === 'task_complete')) {
        const text = typeof d.payload.last_agent_message === 'string' ? d.payload.last_agent_message.trim() : ''
        return {
          uuid: d.payload.turn_id ? `${d.payload.turn_id}:done` : `${ts}:done`,
          role: 'assistant',
          timestamp: ts,
          content: [],
          turnEnd: true,
          ...(aborted ? { aborted: true } : {}),
          startedAtSeconds: d.payload.started_at,
          lastText: text,
          internal: true,
        }
      }
      // A new turn began. Not shown in chat; it makes an earlier task_complete no longer the last word.
      if (d.type === 'event_msg' && d.payload?.type === 'task_started') {
        return { uuid: `${d.payload.turn_id || ts}:start`, role: 'assistant', timestamp: ts, content: [], internal: true }
      }
      if (d.type !== 'response_item' || !d.payload?.type) return null
      const p = d.payload
      if (p.type === 'message') {
        if (p.role !== 'user' && p.role !== 'assistant') return null
        const text = codexExtractText(p.content)
        if (!text || CODEX_META_PREFIXES.some(pre => text.startsWith(pre))) return null
        const progress = p.role === 'assistant' && p.phase === 'commentary'
        return { uuid: p.id || `${ts}:msg`, role: p.role, timestamp: ts,
          ...(progress ? { phase: 'commentary' } : {}), content: [{ type: 'text', text }] }
      }
      if (p.type === 'reasoning') {
        const text = codexExtractText(p.summary)
        return text ? { uuid: p.id || `${ts}:reason`, role: 'assistant', timestamp: ts, content: [{ type: 'thinking', thinking: text }] } : null
      }
      if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        return {
          uuid: p.call_id || `${ts}:call`, role: 'assistant', timestamp: ts,
          content: [{ type: 'tool_use', id: p.call_id, name: p.name, input: p.type === 'function_call' ? parseArgs(p.arguments) : parseArgs(p.input) }],
        }
      }
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const raw = p.output ?? ''
        let content = raw
        let isError = false
        try {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.output === 'string') content = parsed.output
            if (parsed.metadata?.exit_code != null && parsed.metadata.exit_code !== 0) isError = true
          }
        } catch {}
        return { uuid: p.call_id || `${ts}:out`, role: 'user', timestamp: ts, content: [{ type: 'tool_result', tool_use_id: p.call_id, content, is_error: isError }] }
      }
      return null
    } catch { return null }
  },

  // Only trust explicit lifecycle events, never strings embedded in a tool result.
  // Read once, capped. A large record with an invisible start is inconclusive.
  turnState(fpath, size, cutoff) {
    const bytes = Math.min(size, 512 * 1024)
    const fd = fs.openSync(fpath, 'r')
    try {
      const buf = Buffer.allocUnsafe(bytes)
      if (fs.readSync(fd, buf, 0, bytes, size - bytes) !== bytes) return 'unknown'
      if (buf[bytes - 1] !== 10) return 'unknown'
      const rows = buf.toString('utf8').split('\n')
      for (let i = rows.length - 1; i >= (bytes < size ? 1 : 0); i--) {
        if (!rows[i].trim()) continue
        let record
        try { record = JSON.parse(rows[i]) } catch { return 'unknown' }
        const time = Date.parse(record?.timestamp)
        if (!Number.isFinite(time)) return 'unknown'
        if (time >= cutoff) return 'recent'
        // Look past only known bookkeeping. A new input or tool call after
        // an old completion is never evidence that this turn also finished.
        if (record.type === 'token_usage_record') continue
        if (record.type === 'response_item') return 'working'
        if (record.type !== 'event_msg') return 'unknown'
        switch (record.payload?.type) {
          case 'task_started': case 'turn_started': return 'working'
          case 'task_complete': case 'turn_complete': case 'turn_aborted':
          case 'turn_completed': case 'task_aborted': return 'ended'
          case 'token_count': case 'thread_settings_applied': continue
          default: return 'unknown'
        }
      }
      return 'unknown'
    } finally { fs.closeSync(fd) }
  },

  // Text that was typed into this chat, for delivery receipts.
  userInputTexts(line) {
    let d
    try { d = JSON.parse(line) } catch { return [] }
    const p = d?.payload
    if (d?.type === 'event_msg' && p?.type === 'user_message') return typeof p.message === 'string' && p.message ? [p.message] : []
    if (d?.type !== 'response_item' || p?.type !== 'message' || p.role !== 'user') return []
    const text = codexExtractText(p.content)
    return text && !CODEX_META_PREFIXES.some(pre => text.startsWith(pre)) ? [text] : []
  },

  messageTimestampMs(d) {
    if (d?.type === 'response_item' && d.payload?.type === 'message' && (d.payload.role === 'user' || d.payload.role === 'assistant') && d.timestamp) {
      const t = Date.parse(d.timestamp)
      return Number.isNaN(t) ? null : t
    }
    return null
  },

  extractMeta(buf) {
    const meta = extractSessionMeta(buf)
    const cwd = meta.cwd
    const title = extractTitle(buf)
    const str = buf.toString('utf8')
    const isInternalSubagent = Boolean(meta.parentThreadId) || Boolean(meta.source && typeof meta.source === 'object')
    const isProgrammaticSubcall = meta.source === 'exec' || meta.source === 'vscode' || meta.originator === 'codex_exec'
    const isWorker = str.includes('AUTO_WORKER=TRUE') || /^\/home\/user\/(?:auto|autoweb)-/.test(cwd) || isInternalSubagent
    return {
      cwd,
      title,
      isWorker,
      isSubcall: !isWorker && isProgrammaticSubcall,
      subcallRole: !isWorker && isProgrammaticSubcall ? deriveSubcallRole(title) : null,
    }
  },

  discoverOnDisk(meta, config) {
    const byExternal = new Map()
    for (const [fid, entry] of Object.entries(meta)) {
      const ext = entry?.externalId || entry?.codexUuid
      if (entry?.agent === 'codex' && ext) byExternal.set(ext, fid)
    }
    return listCodexFiles(config)
      .filter(f => f.size >= 50)
      .map(f => ({ id: byExternal.get(f.uuid) || f.uuid, externalId: f.uuid, fpath: f.fpath, mtimeMs: f.mtimeMs, size: f.size, agent: 'codex' }))
  },

  parseUsage(text, featherId) {
    const events = []
    let cwd = null, model = null, prev = null, rateLimits = null
    const credits = new Map() // last account credit balance seen in each hour
    for (const line of typeof text === 'string' ? text.split('\n') : text) {
      if (!line) continue
      let d
      try { d = JSON.parse(line) } catch { continue }
      const p = d?.payload
      if (!p || typeof p !== 'object') continue
      if (d.type === 'session_meta' && typeof p.cwd === 'string') { cwd = p.cwd; continue }
      if (d.type === 'turn_context') { if (typeof p.cwd === 'string') cwd = p.cwd; if (typeof p.model === 'string') model = p.model; continue }
      if (d.type !== 'event_msg' || p.type !== 'token_count') continue
      const at = Date.parse(d.timestamp)
      if (!Number.isFinite(at)) continue
      const total = p.info?.total_token_usage
      const last = p.info?.last_token_usage
      let u = null
      if (total && typeof total === 'object') {
        if (prev && total.total_tokens >= prev.total_tokens) {
          u = {
            input_tokens: total.input_tokens - prev.input_tokens,
            cached_input_tokens: total.cached_input_tokens - prev.cached_input_tokens,
            cache_write_input_tokens: (total.cache_write_input_tokens || 0) - (prev.cache_write_input_tokens || 0),
            output_tokens: total.output_tokens - prev.output_tokens,
          }
        } else u = last || total
        prev = total
      } else if (last) u = last
      if (p.rate_limits && (!p.rate_limits.limit_id || p.rate_limits.limit_id === 'codex') && typeof p.rate_limits === 'object' && (!rateLimits || at >= rateLimits.at)) rateLimits = { at, ...p.rate_limits }
      const balance = p.rate_limits?.credits?.unlimited ? NaN : Number.parseFloat(p.rate_limits?.credits?.balance)
      if (Number.isFinite(balance)) credits.set(Math.floor(at / 3_600_000), [at, balance])
      if (!u) continue
      const input = Math.max(0, Number(u.input_tokens) || 0)
      const cacheRead = Math.max(0, Number(u.cached_input_tokens) || 0)
      const output = Math.max(0, Number(u.output_tokens) || 0)
      if (input + cacheRead + output === 0) continue
      events.push({
        at, harness: 'codex', provider: 'openai-codex', model: model || 'codex',
        sessionId: featherId, cwd,
        input: Math.max(0, input - cacheRead), output, cacheRead,
        cacheWrite: Math.max(0, Number(u.cache_write_input_tokens) || 0), cost: null,
      })
    }
    return { events, rateLimits, credits: [...credits.values()] }
  },

  cleanup(sessionId, entry, config) {
    const fpath = findCodexPath(sessionId, entry, config)
    if (fpath) { try { fs.unlinkSync(fpath) } catch {} }
  },
}
