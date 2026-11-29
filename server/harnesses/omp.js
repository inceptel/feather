import fs from 'node:fs'
import path from 'node:path'
import { launchInTmux, shellQuote } from '../tmux.js'
import { isInternalSidecarText, sanitizeModel } from './common.js'

const OMP_VISIBLE_ROLES = new Set(['user', 'assistant', 'toolResult'])

function findOmpPath(sessionId, config) {
  const dir = path.join(config.harness.ompSessionsDir, sessionId)
  if (!fs.existsSync(dir)) return null
  try {
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().reverse()
    return files.length ? path.join(dir, files[0]) : null
  } catch { return null }
}

function readOmpHead(fpath) {
  try {
    const fd = fs.openSync(fpath, 'r')
    const buf = Buffer.alloc(Math.min(64 * 1024, fs.fstatSync(fd).size))
    fs.readSync(fd, buf, 0, buf.length, 0)
    fs.closeSync(fd)
    return buf
  } catch { return null }
}

function parseSessionHeader(buf) {
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue
    try {
      const d = JSON.parse(line)
      if (d.type === 'session') return { ompId: d.id || null, cwd: d.cwd || '', title: d.title || null }
    } catch {}
  }
  return { ompId: null, cwd: '', title: null }
}

function extractTitle(buf) {
  const hdr = parseSessionHeader(buf)
  if (hdr.title) return hdr.title.slice(0, 200)
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue
    try {
      const d = JSON.parse(line)
      if (d.type === 'message' && d.message?.role === 'user') {
        const c = d.message.content
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b.type === 'text' && b.text).map(b => b.text).join(' ') : ''
        if (text.trim()) return text.trim().slice(0, 200)
      }
    } catch {}
  }
  return null
}

function buildOmpCommand({ id, cwd, model, promptFile, bridgeEnv, config, resumeId = null }) {
  const sessionDir = path.join(config.harness.ompSessionsDir, id)
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  const chosenModel = sanitizeModel(model) || sanitizeModel(config.ompModel)
  const thinking = config.ompThinking || 'medium'
  const args = [
    'omp',
    chosenModel ? `--model ${shellQuote(chosenModel)}` : '',
    thinking ? `--thinking ${shellQuote(thinking)}` : '',
    resumeId ? `--resume ${shellQuote(resumeId)}` : '',
    promptFile ? `--append-system-prompt ${shellQuote(promptFile)}` : '',
    `--session-dir ${shellQuote(sessionDir)}`,
    '--allow-home',
  ].filter(Boolean).join(' ')
  return `${bridgeEnv} ${args}`.trim()
}

export default {
  id: 'omp',
  binary: 'omp',
  label: 'oh-my-pi',
  color: '#ff7b00',
  capabilities: { tmux: true, streaming: true, modelFlag: true },

  transcriptPath(sessionId, _entry, config) {
    return findOmpPath(sessionId, config)
  },

  spawn({ id, cwd, model, promptFile, bridgeEnv, config }) {
    const cmd = buildOmpCommand({ id, cwd, model, promptFile, bridgeEnv, config })
    launchInTmux(id, cmd, cwd || config.home, { home: config.home })
  },

  resume({ id, cwd, model, promptFile, bridgeEnv, config }) {
    const fpath = findOmpPath(id, config)
    const head = fpath ? readOmpHead(fpath) : null
    const hdr = head ? parseSessionHeader(head) : { ompId: null, cwd: '' }
    const cmd = buildOmpCommand({ id, cwd: cwd || hdr.cwd, model, promptFile, bridgeEnv, config, resumeId: hdr.ompId })
    launchInTmux(id, cmd, cwd || hdr.cwd || config.home, { home: config.home })
  },

  parseLine(line) {
    try {
      const d = JSON.parse(line)
      if (d.type !== 'message' || !d.message || !OMP_VISIBLE_ROLES.has(d.message.role)) return null
      const msg = d.message
      const ts = d.timestamp || (msg.timestamp ? new Date(msg.timestamp).toISOString() : undefined)
      if (msg.role === 'toolResult') {
        const text = Array.isArray(msg.content)
          ? msg.content.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n')
          : typeof msg.content === 'string' ? msg.content : ''
        return {
          uuid: d.id, role: 'assistant', timestamp: ts,
          content: [{ type: 'tool_result', tool_use_id: msg.toolCallId, name: msg.toolName, content: text, is_error: !!msg.isError }],
        }
      }
      const c = msg.content
      if (!c || (Array.isArray(c) && !c.length) || (typeof c === 'string' && !c.trim())) return null
      const blocks = typeof c === 'string'
        ? [{ type: 'text', text: c.trim() }]
        : c.map(b => b.type === 'toolCall' ? { type: 'tool_use', id: b.id, name: b.name, input: b.arguments, intent: b.intent } : b)
      if (blocks.length === 1 && blocks[0]?.type === 'text' && isInternalSidecarText(blocks[0].text)) return null
      const visible = blocks.some(b =>
        (b.type === 'text' && b.text?.trim()) ||
        (b.type === 'thinking' && b.thinking?.trim()) ||
        b.type === 'tool_use' || b.type === 'tool_result'
      )
      if (!visible) return null
      const turnEnd = msg.role === 'assistant' && msg.stopReason === 'stop' && !blocks.some(x => x.type === 'tool_use')
      return { uuid: d.id, role: msg.role, timestamp: ts, content: blocks, ...(turnEnd ? { turnEnd: true } : {}) }
    } catch { return null }
  },

  messageTimestampMs(d) {
    if (d?.type === 'message' && (d.message?.role === 'user' || d.message?.role === 'assistant') && d.timestamp) {
      const t = Date.parse(d.timestamp)
      return Number.isNaN(t) ? null : t
    }
    return null
  },

  extractMeta(buf) {
    const hdr = parseSessionHeader(buf)
    const str = buf.toString('utf8')
    return { cwd: hdr.cwd, title: extractTitle(buf), isWorker: str.includes('AUTO_WORKER=TRUE') }
  },

  discoverOnDisk(_meta, config) {
    const out = []
    const root = config.harness.ompSessionsDir
    if (!fs.existsSync(root)) return out
    for (const dir of fs.readdirSync(root)) {
      const fpath = findOmpPath(dir, config)
      if (!fpath) continue
      try {
        const stat = fs.statSync(fpath)
        if (stat.size < 50) continue
        out.push({ id: dir, fpath, mtimeMs: stat.mtimeMs, size: stat.size, agent: 'omp' })
      } catch {}
    }
    return out
  },

  parseUsage(text, sessionId) {
    const events = []
    let cwd = null
    for (const line of text.split('\n')) {
      if (!line) continue
      if (!cwd && line.includes('"session"')) {
        try { const h = JSON.parse(line); if (h?.type === 'session' && h.cwd) { cwd = h.cwd; continue } } catch {}
      }
      if (!line.includes('"usage"')) continue
      let d
      try { d = JSON.parse(line) } catch { continue }
      if (d?.type !== 'message' || (d.message?.role && d.message.role !== 'assistant')) continue
      const u = d.message?.usage
      if (!u || typeof u !== 'object') continue
      const at = Date.parse(d.timestamp)
      if (!Number.isFinite(at)) continue
      events.push({
        at, harness: 'omp', provider: d.message.provider || null, model: d.message.model || 'unknown',
        sessionId, cwd,
        input: Number(u.input) || 0, output: Number(u.output) || 0,
        cacheRead: Number(u.cacheRead) || 0, cacheWrite: Number(u.cacheWrite) || 0,
        cost: Number.isFinite(u.cost?.total) ? u.cost.total : null,
      })
    }
    return events
  },

  cleanup(sessionId, _entry, config) {
    try { fs.rmSync(path.join(config.harness.ompSessionsDir, sessionId), { recursive: true, force: true }) } catch {}
    try { fs.rmSync(path.join(config.harness.ompAgentDirsDir, sessionId), { recursive: true, force: true }) } catch {}
  },
}
