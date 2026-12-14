import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

export function chatFolderSlug(name) {
  return String(name || 'new-chat').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'new-chat'
}

export function allocateChatFolder(root, name) {
  fs.mkdirSync(root, { recursive: true })
  const slug = chatFolderSlug(name)
  for (let n = 1; n < 10_000; n++) {
    const cwd = path.join(root, n === 1 ? slug : `${slug}-${n}`)
    try { fs.mkdirSync(cwd); return cwd }
    catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  throw httpError(500, 'could not allocate a unique chat folder')
}
