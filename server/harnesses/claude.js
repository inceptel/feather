import fs from 'node:fs'
import path from 'node:path'
import { launchInTmux, shellQuote } from '../tmux.js'
import { isBootstrapPrompt, sanitizeModel, textParts } from './common.js'

const STRIP_TAGS = ['local-command-caveat', 'command-name', 'command-message', 'command-args', 'persisted-output']

function ensureClaudeTrust(cwd, home) {
  const trustedCwd = cwd || home
  const cfg = path.join(home, '.claude.json')
  let settings = {}
  try { settings = JSON.parse(fs.readFileSync(cfg, 'utf8')) }
  catch (e) { if (e.code !== 'ENOENT') return }
  const projects = settings.projects && typeof settings.projects === 'object' ? settings.projects : {}
  if (projects[trustedCwd]?.hasTrustDialogAccepted === true) return
  const next = { ...settings, projects: { ...projects, [trustedCwd]: { ...(projects[trustedCwd] || {}), hasTrustDialogAccepted: true } } }
  const tmp = `${cfg}.tmp-${process.pid}`
  try {
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(tmp, cfg)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch {}
    console.warn(`[claude] could not persist trust for ${trustedCwd}: ${e.message}`)
  }
}

export function findClaudePath(sessionId, config) {
  const root = config.harness.claudeProjectsDir
  if (!fs.existsSync(root)) return null
  for (const dir of fs.readdirSync(root)) {
    const p = path.join(root, dir, `${sessionId}.jsonl`)
    if (fs.existsSync(p)) return p
  }
  return null
}

function extractCwd(buf) {
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue
    try { const d = JSON.parse(line); if (d.cwd) return d.cwd } catch {}
  }
  return ''
}

const WORKER_PROMPT_RE = /(?:AUTO_WORKER=TRUE|"entrypoint":"sdk-|You are the caretaker\.|You are the marketer:|You are the replyguy|You are a background (?:caretaker|marketer|replyguy))/

function extractTitle(buf) {
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue
    try {
      const d = JSON.parse(line)
      if (d.type !== 'user' || d.isMeta || d.isSidechain || !d.message?.content) continue
      let text = typeof d.message.content === 'string'
        ? d.message.content
        : Array.isArray(d.message.content)
          ? d.message.content.filter(b => b.type === 'text' && b.text).map(b => b.text).join(' ')
          : ''
      text = text.replace(/\[Attached (?:image|file): [^\]]+\]\s*(?:\([^)]*\))?/g, '').trim()
      if (text.startsWith('<command-message>')) {
        const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()
        const name = text.match(/<command-name>([\s\S]*?)<\/command-name>/)?.[1] || '/cmd'
        if (args) return `${name} ${args}`.slice(0, 200)
        continue
      }
      text = text.replace(/^<pasted_content[^>]*>\s*/i, '').replace(/<\/pasted_content>\s*$/i, '').trim()
      if (text && !text.startsWith('<') && !isBootstrapPrompt(text)) return text.slice(0, 200)
    } catch {}
  }
  return null
}

export default {
  id: 'claude',
  binary: 'claude',
  label: 'Claude Code',
  color: '#4aba6a',
  headBytes: 64 * 1024,
  capabilities: { tmux: true, streaming: false, modelFlag: true },

  transcriptPath(sessionId, _entry, config) {
    return findClaudePath(sessionId, config)
  },

  spawn({ id, cwd, model, promptFile, bridgeEnv, config }) {
    ensureClaudeTrust(cwd, config.home)
    const m = sanitizeModel(model)
    const args = [
      'claude',
      `--session-id ${shellQuote(id)}`,
      promptFile ? `--append-system-prompt-file ${shellQuote(promptFile)}` : '',
      m ? `--model ${shellQuote(m)}` : '',
      '--dangerously-skip-permissions',
      '--disallowed-tools AskUserQuestion,SendFeedback',
    ].filter(Boolean).join(' ')
    launchInTmux(id, `${bridgeEnv} ${args}`.trim(), cwd || config.home, { home: config.home, dismissStartup: true })
  },

  resume({ id, cwd, model, promptFile, bridgeEnv, config }) {
    let sessionCwd = cwd
    if (!sessionCwd) {
      const fpath = findClaudePath(id, config)
      if (fpath) {
        try {
          const fd = fs.openSync(fpath, 'r')
          const buf = Buffer.alloc(Math.min(8192, fs.fstatSync(fd).size))
          fs.readSync(fd, buf, 0, buf.length, 0)
          fs.closeSync(fd)
          sessionCwd = extractCwd(buf)
        } catch {}
      }
    }
    ensureClaudeTrust(sessionCwd, config.home)
    const m = sanitizeModel(model)
    const args = [
      'claude',
      `--resume ${shellQuote(id)}`,
      promptFile ? `--append-system-prompt-file ${shellQuote(promptFile)}` : '',
      m ? `--model ${shellQuote(m)}` : '',
      '--dangerously-skip-permissions',
      '--disallowed-tools AskUserQuestion,SendFeedback',
    ].filter(Boolean).join(' ')
    launchInTmux(id, `${bridgeEnv} ${args}`.trim(), sessionCwd || config.home, { home: config.home, dismissStartup: true })
  },

  parseLine(line) {
    try {
      const d = JSON.parse(line)
      if (d.type !== 'user' && d.type !== 'assistant') return null
      if (d.isSidechain || d.isMeta || !d.message) return null
      const content = d.message.content
      if (!content || (Array.isArray(content) && !content.length) || (typeof content === 'string' && !content.trim())) return null
      let blocks
      if (typeof content === 'string') {
        let text = content
        for (const tag of STRIP_TAGS) text = text.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g'), '')
        text = text.trim()
        if (!text) return null
        blocks = [{ type: 'text', text }]
      } else {
        blocks = content
      }
      const visible = blocks.some(b =>
        (b.type === 'text' && b.text?.trim()) ||
        (b.type === 'thinking' && b.thinking?.trim()) ||
        b.type === 'tool_use' || b.type === 'tool_result'
      )
      if (!visible) return null
      const turnEnd = d.type === 'assistant' && d.message.stop_reason === 'end_turn'
      return { uuid: d.uuid, role: d.message.role, timestamp: d.timestamp, content: blocks, ...(turnEnd ? { turnEnd: true } : {}) }
    } catch { return null }
  },

  // Text that was typed into this chat, for delivery receipts. It includes a
  // message queued while Claude was mid-turn, which parseLine does not show.
  // Tool output, subagent lines and model text are not input.
  userInputTexts(line) {
    let d
    try { d = JSON.parse(line) } catch { return [] }
    if (!d || d.isSidechain) return []
    if (d.type === 'queue-operation') return d.operation === 'enqueue' ? textParts(d.content) : []
    if (d.type === 'attachment') return d.attachment?.type === 'queued_command' ? textParts(d.attachment.prompt) : []
    if (d.type === 'user' && !d.isMeta && !d.isCompactSummary) return textParts(d.message?.content)
    return []
  },

  messageTimestampMs(d) {
    if ((d?.type === 'user' || d?.type === 'assistant') && !d.isMeta && d.timestamp) {
      const t = Date.parse(d.timestamp)
      return Number.isNaN(t) ? null : t
    }
    return null
  },

  extractMeta(buf) {
    const cwd = extractCwd(buf)
    const str = buf.toString('utf8')
    const isWorker = WORKER_PROMPT_RE.test(str) || /^\/home\/user\/(?:auto|autoweb)-|\.feather\/room-runs\//.test(cwd)
    return { cwd, title: extractTitle(buf), isWorker }
  },

  discoverOnDisk(_meta, config) {
    const out = []
    const root = config.harness.claudeProjectsDir
    if (!fs.existsSync(root)) return out
    for (const dir of fs.readdirSync(root)) {
      if (/-home-user-(?:auto|autoweb)-|feather-aw|-feather-room-runs-/.test(dir)) continue
      const dirPath = path.join(root, dir)
      let files
      try { files = fs.readdirSync(dirPath) } catch { continue }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue
        const fpath = path.join(dirPath, f)
        try {
          const stat = fs.statSync(fpath)
          if (stat.size < 50) continue
          out.push({ id: f.slice(0, -6), fpath, mtimeMs: stat.mtimeMs, size: stat.size, agent: 'claude' })
        } catch {}
      }
    }
    return out
  },

  parseUsage(text, sessionId) {
    const byId = new Map()
    let order = 0
    for (const line of typeof text === 'string' ? text.split('\n') : text) {
      if (!line.includes('"usage"')) continue
      let entry
      try { entry = JSON.parse(line) } catch { continue }
      if (entry?.type !== 'assistant') continue
      const msg = entry.message
      const u = msg?.usage
      if (!u || typeof msg.model !== 'string' || msg.model.startsWith('<')) continue
      const at = Date.parse(entry.timestamp)
      if (!Number.isFinite(at)) continue
      const key = typeof msg.id === 'string' ? msg.id : `l-${order++}`
      byId.set(key, {
        at, harness: 'claude', provider: 'anthropic', model: msg.model,
        sessionId: entry.sessionId || sessionId, cwd: entry.cwd || null,
        input: Number(u.input_tokens) || 0,
        output: Number(u.output_tokens) || 0,
        cacheRead: Number(u.cache_read_input_tokens) || 0,
        cacheWrite: Number(u.cache_creation_input_tokens) || 0,
        cost: null,
      })
    }
    return [...byId.values()]
  },

  cleanup(sessionId, _entry, config) {
    const fpath = findClaudePath(sessionId, config)
    if (fpath) { try { fs.unlinkSync(fpath) } catch {} }
  },
}
