import fs from 'node:fs/promises'
import path from 'node:path'
import { modelInfo } from './model-info.js'

// A model picked in the TUI can change before another turn is recorded.
// Match only the status area beneath the prompt, never a message or the
// highlighted option in an open model picker. Nothing else leaves the pane.
export function codexFooter(screen) {
  const lines = screen.trimEnd().split('\n').slice(-12)
  const divider = lines.findLastIndex(l => /^\s*[─━]{6,}/.test(l))
  if (divider < 0 || !lines.slice(0,divider).some(l => /^\s*[›❯]/.test(l))) return null
  const first = lines.slice(divider+1).find(line => line.trim())?.trim() || ''
  const match = first.match(/^((?:gpt-[a-z\d][\w.-]*|o\d[\w.-]*))(?:\s+([a-z]+))?(?:\s*⚡(?:\s*fast)?)?\s*(?:[·•│]|$)/i)
  if (!match) return null
  const info = modelInfo(match[1].toLowerCase(),match[2],'terminal')
  return match[2] && !info?.effort ? null : info
}

let warned = false
// Read the CLI's per-thread settings, not the global config or the model
// Feather originally launched. This also covers a hidden or wrapped footer.
export async function codexSettings(rows, config) {
  const result = new Map()
  if (!rows.length) return result
  const dir = path.dirname(config.harness.codexSessionsDir)
  let db
  try {
    const files = (await fs.readdir(dir)).filter(n => /^state_\d+\.sqlite$/.test(n))
    if (!files.length) return result
    const latest = files.sort((a,b) => b.localeCompare(a,'en',{numeric:true}))[0]
    const { DatabaseSync } = await import('node:sqlite')
    db = new DatabaseSync(path.join(dir,latest),{readOnly:true})
    const columns = db.prepare('PRAGMA table_info(threads)').all().map(row=>row.name)
    if (!columns.includes('model')) return result
    const effort = columns.includes('reasoning_effort') ? 'reasoning_effort' : 'NULL'
    const select = db.prepare('SELECT model,'+effort+' AS effort FROM threads WHERE id=?')
    for (const {id,entry,live} of rows) {
      const row = select.get(entry?.externalId || entry?.codexUuid || id)
      const info = row && modelInfo(row.model,row.effort,live ? 'session' : 'last')
      if (info) result.set(id,info)
    }
  } catch (e) {
    if (e.code!=='ENOENT' && !warned) {
      warned=true
      console.warn('[models] Codex settings unavailable, using transcripts',e.code || e.name)
    }
  } finally { db?.close() }
  return result
}
