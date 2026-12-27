// iPhone Shortcut capture: a dedicated key on the public intake URL sends a voice memo or text
// into one fixed chat. The key lives in its own 0600 file and is read on every request, so
// replacing the file rotates it and deleting the file revokes it, with no restart.
import fs from 'node:fs'
import path from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { httpError } from '../config.js'
import { MAX_AUDIO_BYTES, deepgramTranscribe, readBounded } from './files.js'

export const COORDINATOR_CHAT_ID = '6b1a91e1-22e8-436a-8d68-468ca72fce20'
export const SHORTCUT_KEY_FILENAME = 'shortcut-coordinator.key'
const MAX_TEXT_BYTES = 64 * 1024
const MAX_JSON_BYTES = 512 * 1024
const MIN_KEY_CHARS = 32
const AUDIO_TYPES = new Set(['video/mp4', 'application/octet-stream'])

const stripBearer = provided => String(provided || '').trim().replace(/^Bearer\s+/i, '')
const mediaType = req => String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()

export function createShortcutService({ keyFile, transcribe, send }) {
  let warned = false

  function readKey() {
    try {
      const key = fs.readFileSync(keyFile, 'utf8').trim()
      return key.length >= MIN_KEY_CHARS ? key : ''
    } catch (e) {
      if (e.code !== 'ENOENT' && !warned) { warned = true; console.warn(`[shortcut] key file unreadable (${e.code || e.message}); shortcut capture is off`) }
      return ''
    }
  }

  function matches(provided) {
    const raw = stripBearer(provided)
    const key = readKey()
    if (!raw || !key) return false
    const a = Buffer.from(raw)
    const b = Buffer.from(key)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  async function handle(req) {
    const type = mediaType(req)
    let text = ''
    let kind = 'text'
    if (type === 'application/json') {
      text = (await readJson(req)).text
    } else if (type === 'text/plain') {
      text = (await readBounded(req, MAX_TEXT_BYTES, 'text exceeds 64 KB limit', { drain: true })).toString('utf8')
    } else if (type.startsWith('audio/') || AUDIO_TYPES.has(type)) {
      kind = 'audio'
      const audio = await readBounded(req, MAX_AUDIO_BYTES, 'audio exceeds 25 MB limit', { drain: true })
      if (!audio.length) throw httpError(400, 'the recording is empty')
      try { text = await transcribe(audio, type) }
      catch (e) { throw httpError(e.status === 503 ? 503 : 502, `transcription failed: ${e.message}`) }
    } else {
      throw httpError(415, 'send the recording as the raw request body (Shortcuts: Request Body = File), or JSON {"text": "..."}')
    }
    text = typeof text === 'string' ? text.trim() : ''
    if (!text) throw httpError(422, kind === 'audio' ? 'no speech found in the recording' : 'text is required')
    await send(text)
    console.log(`[shortcut] ${kind} capture sent (${text.length} chars)`)
    return { ok: true, kind, chars: text.length, transcript: text.length > 140 ? `${text.slice(0, 139)}…` : text }
  }

  return { matches, handle }
}

async function readJson(req) {
  if (mediaType(req) !== 'application/json') return {}
  const raw = await readBounded(req, MAX_JSON_BYTES, 'request body exceeds 512 KB limit', { drain: true })
  let body
  try { body = JSON.parse(raw.toString('utf8') || '{}') } catch { throw httpError(400, 'invalid JSON') }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {}
}

// The key picks the flow: the Shortcut key reaches only the fixed chat, the capture key only capture.
// This route checks the key before it reads any body, so mount it before the global JSON parser.
export function installPublicIntakeRoute(app, { intake, shortcut }) {
  app.post('/api/public/intake', async (req, res) => {
    try {
      const provided = req.get('X-Feather-Intake-Token') || req.get('Authorization') || ''
      if (shortcut.matches(provided)) return res.json(await shortcut.handle(req))
      if (!intake.validateToken(provided)) throw httpError(401, 'invalid intake token')
      res.json(await intake.capture(await readJson(req)))
    } catch (err) {
      const code = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500
      if (err?.closeConnection) res.set('Connection', 'close')
      res.status(code).json({ error: err?.message || 'Internal server error' })
    }
  })
}

export function installShortcutIntake(app, { config, intake, chats, inbox }) {
  const shortcut = createShortcutService({
    keyFile: path.join(config.stateDir, SHORTCUT_KEY_FILENAME),
    transcribe: (audio, contentType) => deepgramTranscribe({ key: config.deepgramKey, audio, contentType }),
    send: async text => { await chats.sendToChat(COORDINATOR_CHAT_ID, text); inbox.clearForSession(COORDINATOR_CHAT_ID) },
  })
  installPublicIntakeRoute(app, { intake, shortcut })
}
