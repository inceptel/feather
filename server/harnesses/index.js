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

function findExecutable(command) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    try {
      const candidate = path.join(dir, command)
      const stat = fs.statSync(candidate, { throwIfNoEntry: false })
      if (!stat?.isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return { candidate, stamp: [candidate, stat.dev, stat.ino, stat.ctimeMs, stat.size].join(':') }
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(e.code)) console.warn(`[agents] checking ${command}: ${e.message}`)
    }
  }
  return null
}

export function executableAvailable(command) {
  return !!findExecutable(command)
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

// Old bookmarks sometimes contain the CLI's transcript ID. Only resolve a
// unique alias on lookup. Never forward a send or resume by a guessed ID.
export function bookmarkId(id, meta) {
  if (!id || Object.hasOwn(meta, id)) return id
  const hits = Object.entries(meta).filter(([, entry]) =>
    entry?.agent === 'codex' && (entry.externalId || entry.codexUuid) === id)
  return hits.length === 1 ? hits[0][0] : id
}

export function detectAgentForSession(sessionId, chatsMeta, config) {
  const entry = chatsMeta[sessionId]
  if (entry?.agent && ADAPTERS.has(entry.agent)) return entry.agent
  for (const adapter of ADAPTERS.values()) {
    if (adapter.transcriptPath(sessionId, entry, config)) return adapter.id
  }
  return config.defaultAgent || 'claude'
}

// Share probes while the executable is unchanged. Bound the cache lifetime for
// launchers whose underlying package can be upgraded without replacing the file.
const versions = new Map()
const VERSION_TTL_MS = 5 * 60_000

function cliVersion(id, { candidate, stamp }) {
  const cached = versions.get(id)
  if (cached?.stamp === stamp && Date.now() < cached.expires) return cached.promise

  const promise = new Promise(resolve => {
    execFile(candidate, ['--version'], { encoding: 'utf8', timeout: 3000 }, (err, stdout) => {
      const version = err ? '' : stdout.trim().split('\n')[0]
      if (!version && versions.get(id)?.promise === promise) {
        versions.delete(id)
        console.warn(`[agents] ${id} --version: ${err?.message || 'empty response'}`)
      }
      resolve(version)
    })
  })
  versions.set(id, { stamp, expires: Date.now() + VERSION_TTL_MS, promise })
  return promise
}

export async function listAgents() {
  return Promise.all(allAdapters().map(async a => {
    const executable = findExecutable(a.binary)
    if (!executable) versions.delete(a.id)
    const version = executable && a.id !== 'claude' ? await cliVersion(a.id, executable) : ''
    return {
      id: a.id,
      label: version ? `${a.label} ${version}` : a.label,
      color: a.color,
      available: !!executable,
      capabilities: a.capabilities,
    }
  }))
}
