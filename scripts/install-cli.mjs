#!/usr/bin/env node
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureCliLinks } from '../server/core/cli-install.js'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const binArgIdx = process.argv.indexOf('--bin-dir')
const binDir = binArgIdx >= 0 && process.argv[binArgIdx + 1]
  ? path.resolve(process.argv[binArgIdx + 1])
  : path.join(os.homedir(), '.local', 'bin')

const results = ensureCliLinks({ appDir, binDir })
for (const r of results) {
  console.log(`${r.name.padEnd(18)} ${r.status.padEnd(12)} ${r.dest || r.src}`)
}

const pathParts = String(process.env.PATH || '').split(path.delimiter).map(p => path.resolve(p))
if (!pathParts.includes(path.resolve(binDir))) {
  console.warn(`\nNote: ${binDir} is not on PATH. Add to your shell profile:\n  export PATH="${binDir}:$PATH"`)
}
