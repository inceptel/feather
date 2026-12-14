import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function loadEnvFile(filePath) {
  let text = ''
  try { text = fs.readFileSync(filePath, 'utf8') } catch (e) { if (e.code !== 'ENOENT') console.warn(`[config] could not read ${filePath}: ${e.message}`); return }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=["']?(.+?)["']?\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
}

export function readKeyvaultKey(name, homeDir = os.homedir(), env = process.env) {
  if (typeof env[name] === 'string' && env[name]) return env[name]
  try {
    const text = fs.readFileSync(path.join(homeDir, 'keyvault.txt'), 'utf8')
    for (const line of text.split('\n')) {
      const m = line.match(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*"?([^"\\s]+)"?\\s*$`))
      if (m) return m[1]
    }
  } catch (e) { if (e.code !== 'ENOENT') console.warn(`[config] keyvault read failed: ${e.message}`) }
  return null
}

function defaultGateways(homeDir, env) {
  if (env.FEATHER_LLM_GATEWAYS) {
    try {
      const parsed = JSON.parse(env.FEATHER_LLM_GATEWAYS)
      if (Array.isArray(parsed)) return parsed
    } catch (e) { console.warn(`[config] invalid FEATHER_LLM_GATEWAYS JSON: ${e.message}`) }
  }
  const gateways = []
  const ompUrl = (env.FEATHER_OMP_AUTH_GATEWAY_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '')
  const ompTokenFile = env.FEATHER_OMP_AUTH_GATEWAY_TOKEN_FILE || path.join(homeDir, '.omp/auth-gateway.token')
  if (ompUrl && fs.existsSync(ompTokenFile)) {
    gateways.push({
      name: 'omp-gateway',
      url: `${ompUrl}/v1/chat/completions`,
      tokenFile: ompTokenFile,
      model: env.FEATHER_INBOX_MODEL || 'openai-codex/gpt-6-luna',
    })
  }
  gateways.push({
    name: 'openrouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    tokenEnv: 'OPENROUTER_API_KEY',
    model: env.FEATHER_INBOX_FALLBACK_MODEL || 'anthropic/claude-haiku-4.5',
  })
  return gateways
}

const OMP_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto'])

function resolveOmpThinking(raw) {
  const val = String(raw ?? 'medium').trim()
  return OMP_THINKING_LEVELS.has(val) ? val : 'medium'
}

export function assertDirectoryOrMissing(dirPath, label) {
  if (!fs.existsSync(dirPath)) return
  if (!fs.statSync(dirPath).isDirectory()) {
    throw new Error(`${label} exists and is not a directory: ${dirPath}`)
  }
}

export function ensureOwnerOnlyFile(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.chmodSync(filePath, 0o600)
  } catch (e) { console.warn(`[config] chmod 0600 failed on ${filePath}: ${e.message}`) }
}

export function loadConfig(env = process.env) {
  const home = env.HOME || os.homedir()
  loadEnvFile(path.join(home, '.env'))
  const featherHome = path.join(home, '.feather')
  const rawStateDir = env.FEATHER_STATE_DIR
  if (rawStateDir && !path.isAbsolute(rawStateDir)) {
    throw new Error(`FEATHER_STATE_DIR must be an absolute path: ${rawStateDir}`)
  }
  const stateDir = rawStateDir ? path.resolve(rawStateDir) : path.join(featherHome, 'v3-state')
  const uploadsDir = path.join(stateDir, 'uploads')
  assertDirectoryOrMissing(stateDir, 'FEATHER_STATE_DIR')
  assertDirectoryOrMissing(uploadsDir, 'uploadsDir')
  const appDir = path.resolve(import.meta.dirname, '..')
  const readOnly = /^(1|true|yes|on)$/i.test(String(env.FEATHER_READ_ONLY || ''))
  const voiceEnabled = /^(1|true|yes|on)$/i.test(String(env.FEATHER_VOICE || ''))
  const standbyPoolCapacity = Math.min(4, Math.max(0, parseInt(env.FEATHER_STANDBY_POOL || '0', 10) || 0))

  return {
    port: parseInt(env.PORT || '4875', 10),
    host: env.HOST || '127.0.0.1',
    home,
    appDir,
    staticDir: path.join(appDir, 'static'),
    stateDir,
    uploadsDir,
    cacheDir: path.join(stateDir, 'cache'),
    sidecarsDir: path.join(stateDir, 'sidecars'),
    projectsDir: path.resolve(env.FEATHER_PROJECTS_DIR || path.join(home, 'projects')),
    wikiDir: path.resolve(env.FEATHER_WIKI_DIR || path.join(home, 'wiki')),
    defaultAgent: env.FEATHER_DEFAULT_AGENT || 'claude',
    readOnly,
    voiceEnabled,
    voicePort: parseInt(env.FEATHER_VOICE_PORT || '4930', 10),
    standbyPoolCapacity,
    reapOwnedOnly: !/^(0|false|no|off)$/i.test(String(env.FEATHER_REAP_OWNED_ONLY ?? '1')),
    idleMs: Number(env.FEATHER_IDLE_MS) || 60 * 60 * 1000,
    autopilotMaxIterations: env.FEATHER_AUTOPILOT_MAX_ITERATIONS != null ? Math.max(0, parseInt(env.FEATHER_AUTOPILOT_MAX_ITERATIONS, 10) || 0) : 50,
    publicOrigin: (env.FEATHER_PUBLIC_ORIGIN || '').replace(/\/+$/, ''),
    publicHost: (env.FEATHER_PUBLIC_HOST || '').trim().toLowerCase(),
    deepgramKey: env.FEATHER_DEEPGRAM_API_KEY || readKeyvaultKey('FEATHER_DEEPGRAM_API_KEY', home, env) || '',
    openaiKey: env.FEATHER_OPENAI_API_KEY || readKeyvaultKey('FEATHER_OPENAI_API_KEY', home, env) || '',
    ompAuthGatewayUrl: (env.FEATHER_OMP_AUTH_GATEWAY_URL || '').replace(/\/+$/, ''),
    ompAuthGatewayTokenFile: path.resolve(env.FEATHER_OMP_AUTH_GATEWAY_TOKEN_FILE || path.join(home, '.omp/auth-gateway.token')),
    ompModel: (env.FEATHER_OMP_MODEL ?? 'anthropic/claude-opus-5-5').trim(),
    ompThinking: resolveOmpThinking(env.FEATHER_OMP_THINKING),
    llmGateways: defaultGateways(home, env),
    harness: {
      claudeProjectsDir: path.join(home, '.claude/projects'),
      codexSessionsDir: path.join(home, '.codex/sessions'),
      ompSessionsDir: path.join(featherHome, 'omp-sessions'),
      ompAgentDirsDir: path.join(featherHome, 'omp-agents'),
      agySessionsDir: path.join(featherHome, 'agy-sessions'),
      agyBrainDir: path.join(home, '.gemini/antigravity-cli/brain'),
    },
    files: {
      chats: path.join(stateDir, 'chats.json'),
      inbox: path.join(stateDir, 'inbox.json'),
      pins: path.join(stateDir, 'pins.json'),
      starred: path.join(stateDir, 'starred.json'),
      quickLinks: path.join(stateDir, 'quick-links.json'),
      scheduler: path.join(stateDir, 'scheduler.json'),
      schedulerRuns: path.join(stateDir, 'scheduler-runs.jsonl'),
      receipts: path.join(stateDir, 'receipts.json'),
      memory: path.join(stateDir, 'memory-state.json'),
      brief: path.join(stateDir, 'brief.json'),
      intakeToken: path.join(stateDir, 'intake-token'),
      searchDb: path.join(stateDir, 'cache', 'search.db'),
      factsCache: path.join(stateDir, 'cache', 'session-facts.json'),
      providerLimitsCache: path.join(stateDir, 'cache', 'provider-limits.json'),
    },
  }
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status })
}
