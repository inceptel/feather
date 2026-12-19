import fs from 'node:fs'
import path from 'node:path'

const CLI_BINS = ['feather-cli', 'sidecar', 'feather-instance', 'feather-search']

// Ensure ~/.local/bin symlinks point to this Feather v3 checkout's bin/* tools.
// Idempotent and safe: creates binDir if missing, chmod +x targets, replaces stale symlinks,
// and never overwrites an unrelated regular file owned by another package.
export function ensureCliLinks({ appDir, binDir }) {
  const results = []
  fs.mkdirSync(binDir, { recursive: true })
  for (const name of CLI_BINS) {
    const src = path.join(appDir, 'bin', name)
    if (!fs.existsSync(src)) {
      results.push({ name, status: 'missing-source', src })
      continue
    }
    try { fs.chmodSync(src, 0o755) } catch {}
    const dest = path.join(binDir, name)
    let stat = null
    try { stat = fs.lstatSync(dest) } catch (e) { if (e.code !== 'ENOENT') throw e }
    if (stat) {
      if (stat.isSymbolicLink()) {
        const cur = fs.readlinkSync(dest)
        if (path.resolve(path.dirname(dest), cur) === path.resolve(src)) {
          results.push({ name, status: 'ok', dest, src })
          continue
        }
        fs.unlinkSync(dest)
      } else {
        results.push({ name, status: 'skipped-non-symlink', dest, src })
        continue
      }
    }
    fs.symlinkSync(src, dest)
    results.push({ name, status: 'linked', dest, src })
  }
  return results
}
