import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneDefault(defaultValue) {
  return typeof defaultValue === 'function' ? defaultValue() : structuredClone(defaultValue)
}

function fsyncDir(dir) {
  try {
    const fd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  } catch { /* some filesystems do not support fsync on directories */ }
}

function assertNotEscapingSymlink(file, rootDir) {
  if (!fs.existsSync(file)) return
  const realRoot = fs.realpathSync(rootDir)
  const realFile = fs.realpathSync(file)
  if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
    throw new Error(`state file symlink escapes state directory: ${file}`)
  }
}

export function createJsonState({ file, defaultValue = {}, validate = null, mode = 0o600, rootDir = null }) {
  const dir = path.dirname(file)
  const root = rootDir || dir
  const backupFile = `${file}.last-good`
  let updating = false

  function parseFile(target) {
    assertNotEscapingSymlink(target, root)
    const raw = fs.readFileSync(target, 'utf8')
    const parsed = JSON.parse(raw)
    if (validate && !validate(parsed)) throw new Error(`invalid schema in ${path.basename(target)}`)
    return parsed
  }

  // Fail closed on corrupt JSON so we never silently roll back or overwrite user state.
  function read() {
    try {
      return parseFile(file)
    } catch (err) {
      if (err.code === 'ENOENT') return cloneDefault(defaultValue)
      throw new Error(`corrupt state file ${file}: ${err.message}`)
    }
  }

  function recoverFromBackup() {
    const recovered = parseFile(backupFile)
    write(recovered)
    return recovered
  }

  function assertValid() {
    read()
  }

  function write(value) {
    if (validate && !validate(value)) throw new Error(`refusing to write invalid state to ${path.basename(file)}`)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const serialized = JSON.stringify(value, null, 2) + '\n'
    let targetMode = mode
    if (fs.existsSync(file)) {
      assertNotEscapingSymlink(file, root)
      try {
        const stat = fs.statSync(file)
        targetMode = stat.mode & 0o777
        if (fs.readFileSync(file, 'utf8') === serialized) return value
      } catch { /* proceed with write */ }
    }
    const tmp = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
    try {
      const fd = fs.openSync(tmp, 'wx', targetMode)
      try {
        fs.writeFileSync(fd, serialized, 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, backupFile) } catch (e) { console.warn(`[state] backup copy failed for ${path.basename(file)}: ${e.message}`) }
      }
      fs.renameSync(tmp, file)
      fsyncDir(dir)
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

  return { file, backupFile, read, write, update, assertValid, recoverFromBackup }
}
