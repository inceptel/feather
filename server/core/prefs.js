import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

const MAX_PREFS_CHARS = 3200
const MAX_SUMMARY_CHARS = 2400
const PREFS_FILENAME = 'PREFS.md'

export const DEFAULT_PREFS_TEMPLATE = `# Personal Preferences

Write any preferences for new chats here.
`

export function createPrefsService({ wikiDir, maxChars = MAX_PREFS_CHARS }) {
  const filePath = path.join(path.resolve(wikiDir), PREFS_FILENAME)

  function read(file) {
    try { return fs.readFileSync(file, 'utf8') }
    catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[prefs] read failed: ${e.message}`)
      return ''
    }
  }

  const readRaw = () => read(filePath)
  const readSummary = () => read(path.join(wikiDir, 'memory_summary.md')).trim().slice(0, MAX_SUMMARY_CHARS)

  function readForPrompt() {
    const raw = readRaw().trim()
    if (!raw) return ''
    return raw.length > maxChars ? `${raw.slice(0, maxChars - 1)}…` : raw
  }

  function write(content) {
    if (typeof content !== 'string') throw httpError(400, 'content must be a string')
    if (content.length > 32_000) throw httpError(400, 'PREFS.md exceeds 32 KB limit')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, filePath)
    return { path: filePath, bytes: Buffer.byteLength(content, 'utf8') }
  }

  function ensureDefault() {
    if (fs.existsSync(filePath)) return false
    write(DEFAULT_PREFS_TEMPLATE)
    return true
  }

  return { filePath, readRaw, readForPrompt, readSummary, write, ensureDefault }
}
