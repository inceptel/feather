import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneDefault(defaultValue) {
  return typeof defaultValue === 'function' ? defaultValue() : structuredClone(defaultValue)
}

export function createJsonState({ file, defaultValue = {}, validate = null, mode = 0o600 }) {
  const dir = path.dirname(file)
  const backupFile = `${file}.last-good`
  let updating = false

  function parseFile(target) {
    const raw = fs.readFileSync(target, 'utf8')
    const parsed = JSON.parse(raw)
    if (validate && !validate(parsed)) throw new Error(`invalid schema in ${path.basename(target)}`)
    return parsed
  }

  function read() {
    try {
      return parseFile(file)
    } catch (err) {
      if (err.code === 'ENOENT') return cloneDefault(defaultValue)
      try {
        const recovered = parseFile(backupFile)
        console.warn(`[state] recovered ${path.basename(file)} from backup after: ${err.message}`)
        return recovered
      } catch {
        throw new Error(`corrupt state file ${file}: ${err.message}`)
      }
    }
  }

  function write(value) {
    if (validate && !validate(value)) throw new Error(`refusing to write invalid state to ${path.basename(file)}`)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const serialized = JSON.stringify(value, null, 2) + '\n'
    const tmp = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
    try {
      fs.writeFileSync(tmp, serialized, { mode })
      if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, backupFile) } catch (e) { console.warn(`[state] backup copy failed for ${path.basename(file)}: ${e.message}`) }
      }
      fs.renameSync(tmp, file)
    } catch (err) {
      try { fs.unlinkSync(tmp) } catch {}
      throw err
    }
    return value
  }

  function update(mutator) {
    if (updating) throw new Error(`reentrant state update on ${path.basename(file)}`)
    updating = true
    try {
      const current = read()
      const next = mutator(current)
      if (next === current) return current
      return write(next)
    } finally {
      updating = false
    }
  }

  return { file, read, write, update }
}
