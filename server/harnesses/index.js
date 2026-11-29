import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import claude from './claude.js'
import codex from './codex.js'
import omp from './omp.js'
import agy from './agy.js'

const ADAPTERS = new Map([
  ['claude', claude],
  ['codex', codex],
  ['omp', omp],
  ['agy', agy],
])

export function executableAvailable(command) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    try {
      const candidate = path.join(dir, command)
      if (!fs.statSync(candidate).isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return true
    } catch {}
  }
  return false
}

export { sanitizeModel, isInternalSidecarText } from './common.js'

export function getAdapter(id) {
  return ADAPTERS.get(id) || null
}

export function allAdapters() {
  return [...ADAPTERS.values()]
}

export function isSupportedAgent(id) {
  return ADAPTERS.has(id)
}

export function detectAgentForSession(sessionId, chatsMeta, config) {
  const entry = chatsMeta[sessionId]
  if (entry?.agent && ADAPTERS.has(entry.agent)) return entry.agent
  for (const adapter of ADAPTERS.values()) {
    if (adapter.transcriptPath(sessionId, entry, config)) return adapter.id
  }
  return config.defaultAgent || 'claude'
}

let versionPromise = null
let cachedAgents = null

export async function listAgents() {
  if (!cachedAgents) {
    cachedAgents = allAdapters().map(a => ({
      id: a.id,
      label: a.label,
      color: a.color,
      available: executableAvailable(a.binary),
      capabilities: a.capabilities,
    }))
  }
  if (!versionPromise) {
    versionPromise = Promise.all(
      cachedAgents
        .filter(a => a.available && a.id !== 'claude')
        .map(a => new Promise(resolve => {
          execFile(a.id, ['--version'], { encoding: 'utf8', timeout: 3000 }, (err, stdout) => {
            const v = String(stdout || '').trim().split('\n')[0]
            if (!err && v) a.label = `${a.label} ${v}`
            resolve()
          })
        }))
    )
  }
  await versionPromise
  return cachedAgents
}
