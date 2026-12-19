import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { shellQuote } from '../tmux.js'

export function createBridgeTokenStore({ tokensDir, port }) {
  const cache = new Map()
  fs.mkdirSync(tokensDir, { recursive: true, mode: 0o700 })

  const tokenFile = (id) => path.join(tokensDir, createHash('sha256').update(String(id)).digest('hex'))

  function issueEnv(id) {
    const token = randomUUID()
    cache.set(id, token)
    fs.writeFileSync(tokenFile(id), token, { mode: 0o600 })
    const base = `http://127.0.0.1:${port}`
    return [
      `PATH="$HOME/.local/bin:$PATH"`,
      `FEATHER_URL=${shellQuote(base)}`,
      `FEATHER_BRIDGE_URL=${shellQuote(`${base}/api/internal/sessions/${id}/events`)}`,
      `FEATHER_BRIDGE_TOKEN=${shellQuote(token)}`,
      `FEATHER_SESSION_ID=${shellQuote(id)}`,
    ].join(' ')
  }

  function revoke(id) {
    cache.delete(id)
    try { fs.unlinkSync(tokenFile(id)) } catch {}
  }

  function validate(id, provided) {
    if (typeof provided !== 'string' || !provided) return false
    let expected = cache.get(id)
    if (!expected) {
      try {
        expected = fs.readFileSync(tokenFile(id), 'utf8').trim()
        if (expected) cache.set(id, expected)
      } catch { return false }
    }
    if (!expected) return false
    const a = createHash('sha256').update(provided).digest()
    const b = createHash('sha256').update(expected).digest()
    return timingSafeEqual(a, b)
  }

  return { issueEnv, revoke, validate }
}
