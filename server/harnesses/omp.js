import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'
import { launchInTmux, pause, shellQuote, tmuxCapture, tmuxIsActive } from '../tmux.js'
import { sanitizeModel, textParts } from './common.js'

const OMP_VISIBLE_ROLES = new Set(['user', 'assistant', 'toolResult'])
const OMP_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto'])
const OMP_READY_RE = /(?:π\s*>|^╰─)/m
const PROVIDER_CREDENTIAL_ENV = Object.freeze([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'FOUNDRY_BASE_URL', 'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_CLIENT_CERT', 'CLAUDE_CODE_CLIENT_KEY', 'OPENAI_API_KEY',
  'GEMINI_API_KEY', 'COPILOT_GITHUB_TOKEN', 'AZURE_OPENAI_API_KEY', 'GROQ_API_KEY', 'CEREBRAS_API_KEY',
  'XAI_API_KEY', 'OPENROUTER_API_KEY', 'VENICE_API_KEY', 'KILO_API_KEY', 'MISTRAL_API_KEY', 'ZAI_API_KEY',
  'UMANS_AI_CODING_PLAN_API_KEY', 'ABLITERATION_API_KEY', 'MINIMAX_API_KEY', 'OPENCODE_API_KEY',
  'CURSOR_ACCESS_TOKEN', 'CLINE_API_KEY', 'AI_GATEWAY_API_KEY', 'WAFER_SERVERLESS_API_KEY',
  'YOLO_AUTO_API_KEY', 'AWS_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'GOOGLE_APPLICATION_CREDENTIALS', 'OMP_AUTH_BROKER_URL', 'OMP_AUTH_BROKER_TOKEN',
  'OMP_AUTH_BROKER_ACCOUNT_POOL_FILE', 'OMP_PROFILE', 'FEATHER_OPENAI_API_KEY', 'FEATHER_ANTHROPIC_API_KEY',
])

export const OMP_GATEWAY_COMMAND = `env ${PROVIDER_CREDENTIAL_ENV.map(name => `-u ${name}`).join(' ')} omp`

export function ompGatewayModelsConfig({ model = '', baseUrl, tokenCommand }) {
  const providers = new Set(['anthropic', 'openai-codex', 'venice'])
  const selected = model.includes('/') ? model.slice(0, model.indexOf('/')) : ''
  if (selected) providers.add(selected)
  const lines = ['providers:']
  for (const p of providers) {
    lines.push(
      `  ${JSON.stringify(p)}:`,
      `    baseUrl: ${JSON.stringify(baseUrl)}`,
      `    apiKey: ${JSON.stringify(tokenCommand)}`,
      '    transport: pi-native',
    )
  }
  return `${lines.join('\n')}\n`
}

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

export function buildOmpCommand({ id, model, promptFile, bridgeEnv, config, resumeId = null }) {
  const sessionDir = path.join(config.harness.ompSessionsDir, id)
  const agentDir = path.join(config.harness.ompAgentDirsDir, id)
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 })
  const chosenModel = sanitizeModel(model) || sanitizeModel(config.ompModel)
  const thinking = OMP_THINKING_LEVELS.has(config.ompThinking) ? config.ompThinking : 'medium'
  const cfgFile = path.join(config.appDir, 'omp-feather.yml')
  const useGateway = Boolean(config.ompAuthGatewayUrl && config.ompAuthGatewayTokenFile && fs.existsSync(config.ompAuthGatewayTokenFile))
  if (useGateway) {
    const tokenCommand = `!cat ${shellQuote(config.ompAuthGatewayTokenFile)}`
    fs.writeFileSync(path.join(agentDir, 'models.yml'), ompGatewayModelsConfig({ model: chosenModel, baseUrl: config.ompAuthGatewayUrl, tokenCommand }), { mode: 0o600 })
  }
  const binary = useGateway ? OMP_GATEWAY_COMMAND : 'omp'
  const args = [
    binary,
    chosenModel ? `--model ${shellQuote(chosenModel)}` : '',
    thinking ? `--thinking ${shellQuote(thinking)}` : '',
    resumeId ? `--resume ${shellQuote(resumeId)}` : '',
    promptFile ? `--append-system-prompt ${shellQuote(promptFile)}` : '',
    fs.existsSync(cfgFile) ? `--config ${shellQuote(cfgFile)}` : '',
    `--session-dir ${shellQuote(sessionDir)}`,
    '--allow-home',
  ].filter(Boolean).join(' ')
  return `PI_CODING_AGENT_DIR=${shellQuote(agentDir)} ${bridgeEnv} ${args}`.trim()
}

export const isOmpReadyScreen = (screen) => OMP_READY_RE.test(String(screen || ''))

// Wait for OMP's Bun/TUI boot to draw its prompt bar so initial messages aren't pasted into a blank PTY.
export async function waitForOmpReady({
  id, timeoutMs = 30_000, pollMs = 250, settleMs = 400,
  isActiveImpl = tmuxIsActive, captureImpl = tmuxCapture, pauseImpl = pause,
}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isActiveImpl(id)) return false
    if (isOmpReadyScreen(captureImpl(id))) {
      await pauseImpl(settleMs)
      return isActiveImpl(id)
    }
    await pauseImpl(pollMs)
  }
  return false
}

export default {
  id: 'omp',
  binary: 'omp',
  label: 'oh-my-pi',
  color: '#ff7b00',
  capabilities: { tmux: true, streaming: true, modelFlag: true },
  waitUntilReady: waitForOmpReady,

  transcriptPath(sessionId, _entry, config) {
    return findOmpPath(sessionId, config)
  },

  spawn({ id, cwd, model, promptFile, bridgeEnv, config }) {
    const cmd = buildOmpCommand({ id, model, promptFile, bridgeEnv, config })
    launchInTmux(id, cmd, cwd || config.home, { home: config.home })
  },

  resume({ id, cwd, model, promptFile, bridgeEnv, config, launchImpl = launchInTmux }) {
    const fpath = findOmpPath(id, config)
    const head = fpath ? readOmpHead(fpath) : null
    const hdr = head ? parseSessionHeader(head) : { ompId: null, cwd: '' }
    if (!hdr.ompId) {
      throw httpError(500, `OMP session header missing for ${id}; refusing to launch a blank session`)
    }
    const cmd = buildOmpCommand({ id, model, promptFile, bridgeEnv, config, resumeId: hdr.ompId })
    launchImpl(id, cmd, cwd || hdr.cwd || config.home, { home: config.home })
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
        const images = Array.isArray(msg.content)
          ? msg.content.filter(b => b && b.type === 'image' && typeof b.data === 'string' && b.data)
          : []
        const content = images.length
          ? [...(text ? [{ type: 'text', text }] : []), ...images]
          : text
        return {
          uuid: d.id, role: 'assistant', timestamp: ts,
          content: [{ type: 'tool_result', tool_use_id: msg.toolCallId, name: msg.toolName, content, is_error: !!msg.isError, ...(msg.details !== undefined ? { details: msg.details } : {}) }],
        }
      }
      const c = msg.content
      if (!c || (Array.isArray(c) && !c.length) || (typeof c === 'string' && !c.trim())) return null
      const blocks = typeof c === 'string'
        ? [{ type: 'text', text: c.trim() }]
        : c.map(b => b.type === 'toolCall' ? { type: 'tool_use', id: b.id, name: b.name, input: b.arguments, intent: b.intent } : b)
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

  // Text that was typed into this chat, for delivery receipts.
  userInputTexts(line) {
    let d
    try { d = JSON.parse(line) } catch { return [] }
    return d?.type === 'message' && d.message?.role === 'user' ? textParts(d.message.content) : []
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
    for (const line of typeof text === 'string' ? text.split('\n') : text) {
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
