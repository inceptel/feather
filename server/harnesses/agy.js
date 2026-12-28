import fs from 'node:fs'
import path from 'node:path'
import { launchInTmux, pause, shellQuote, tmuxCapture, tmuxIsActive, tmuxName, tmuxPaneTarget, tmuxRun, waitForPaneSettled } from '../tmux.js'
import { sanitizeModel } from './common.js'

const INSTRUCTIONS_MARKER = '[Feather session instructions]'
const READY_REPLY = 'FEATHER_READY'
const TRUST_DIALOG_RE = /Do you trust the contents of this project\?/

// agy shows a blocking "Do you trust the contents of this project?" dialog for each new folder.
// The `-i` instructions still run behind it, so FEATHER_READY alone does not mean the TUI takes input:
// a message pasted then is eaten by the dialog. Feather made (or was given) this folder, so trust it.
export function ensureAgyTrust(cwd, config) {
  if (!cwd) return
  const cfg = path.join(path.dirname(config.harness.agyBrainDir), 'settings.json')
  let settings = {}
  try { settings = JSON.parse(fs.readFileSync(cfg, 'utf8')) }
  catch (e) { if (e.code !== 'ENOENT') { console.warn(`[agy] could not read ${cfg}: ${e.message}`); return } }
  const trusted = Array.isArray(settings.trustedWorkspaces) ? settings.trustedWorkspaces : []
  if (trusted.includes(cwd)) return
  const tmp = `${cfg}.tmp-${process.pid}`
  try {
    fs.mkdirSync(path.dirname(cfg), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify({ ...settings, trustedWorkspaces: [...trusted, cwd] }, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, cfg)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch (e2) { if (e2.code !== 'ENOENT') console.warn(`[agy] could not remove ${tmp}: ${e2.message}`) }
    console.warn(`[agy] could not persist trust for ${cwd}: ${e.message}`)
  }
}

export const agyTrustDialogShown = (screen) => TRUST_DIALOG_RE.test(String(screen || ''))

export function agyTranscriptPath(brainDir, uuid) {
  return path.join(brainDir, uuid, '.system_generated', 'logs', 'transcript_full.jsonl')
}

function agyUserText(content) {
  const text = String(content || '')
  const m = text.match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/)
  return (m ? m[1] : text).trim()
}

function agyIsInstructions(text) {
  return String(text || '').startsWith(INSTRUCTIONS_MARKER)
}

function agyToolResultText(content) {
  const lines = String(content || '').split('\n')
  while (lines.length && /^(Created At|Completed At): /.test(lines[0])) lines.shift()
  return lines.join('\n').trim()
}

function agyConversationFromLog(text) {
  const m = String(text || '').match(/Created conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/)
  return m ? m[1] : null
}

function adoptAgyConversation({ id, logFile, config, onAdopted, shouldContinue = () => true }) {
  let attempts = 0
  const tick = () => {
    if (!shouldContinue()) return
    attempts++
    let uuid = null
    try { uuid = agyConversationFromLog(fs.readFileSync(logFile, 'utf8')) } catch {}
    if (uuid) {
      const fpath = agyTranscriptPath(config.harness.agyBrainDir, uuid)
      fs.mkdirSync(path.dirname(fpath), { recursive: true })
      onAdopted?.(id, uuid, fpath)
      return
    }
    if (attempts < 300 && shouldContinue()) {
      const t = setTimeout(tick, attempts < 20 ? 500 : 2000)
      t.unref?.()
    }
  }
  const t = setTimeout(tick, 500)
  t.unref?.()
}

function launchAgy({ id, entry, cwd, model, systemPrompt, bridgeEnv, config, onAdopted, shouldContinue }) {
  const agyUuid = entry?.externalId || entry?.agyUuid || ''
  const sessionDir = path.join(config.harness.agySessionsDir, id)
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  const logFile = path.join(sessionDir, 'cli.log')
  let instructionsFile = null
  if (!agyUuid) {
    try { fs.unlinkSync(logFile) } catch {}
    if (systemPrompt) {
      instructionsFile = path.join(sessionDir, 'instructions.txt')
      const body = `${INSTRUCTIONS_MARKER}\n${systemPrompt}\n\nThese are standing instructions for this whole conversation, not a task. Acknowledge with only the word ${READY_REPLY}.`
      fs.writeFileSync(instructionsFile, body, { mode: 0o600 })
    }
  }
  const m = sanitizeModel(model)
  const args = [
    'agy',
    `--log-file ${shellQuote(logFile)}`,
    agyUuid ? `--conversation ${shellQuote(agyUuid)}` : '',
    m ? `--model ${shellQuote(m)}` : '',
    '--dangerously-skip-permissions',
    instructionsFile ? `-i "$(cat ${shellQuote(instructionsFile)})"` : '',
  ].filter(Boolean).join(' ')
  ensureAgyTrust(cwd || config.home, config)
  launchInTmux(id, `${bridgeEnv} ${args}`.trim(), cwd || config.home, { home: config.home })
  if (!agyUuid) adoptAgyConversation({ id, logFile, config, onAdopted, shouldContinue })
}

export function isAgyReadyInTranscript(fpath) {
  try {
    const text = fs.readFileSync(fpath, 'utf8')
    for (const line of text.split('\n')) {
      if (!line || !line.includes('PLANNER_RESPONSE')) continue
      try {
        const d = JSON.parse(line)
        if (d.type === 'PLANNER_RESPONSE' && String(d.content || '').trim() === READY_REPLY) return true
      } catch {}
    }
  } catch {}
  return false
}

const acceptTrustDialog = (id) => tmuxRun(['send-keys', '-t', tmuxPaneTarget(id), 'Enter'])

// Clear any blocking folder-trust dialog BEFORE pasting user input into the pane.
export async function ensureAgyInputReady(id, {
  timeoutMs = 8_000, pollMs = 200,
  captureImpl = tmuxCapture, acceptTrustImpl = acceptTrustDialog, pauseImpl = pause,
} = {}) {
  if (!agyTrustDialogShown(captureImpl(id))) return true
  const deadline = Date.now() + timeoutMs
  let acceptedAt = 0
  while (Date.now() < deadline) {
    if (!agyTrustDialogShown(captureImpl(id))) { await pauseImpl(300); return !agyTrustDialogShown(captureImpl(id)) }
    if (Date.now() - acceptedAt > 1500) {
      try { acceptTrustImpl(id) } catch {}
      acceptedAt = Date.now()
    }
    await pauseImpl(pollMs)
  }
  return !agyTrustDialogShown(captureImpl(id))
}

// Ready = FEATHER_READY is in the transcript AND the pane is not behind the trust dialog.
export async function waitForAgyReady({
  id, entry, config, timeoutMs = 45_000, pollMs = 250, settleMs = 600,
  isActiveImpl = tmuxIsActive, captureImpl = tmuxCapture, acceptTrustImpl = acceptTrustDialog, pauseImpl = pause,
}) {
  const existingUuid = entry?.externalId || entry?.agyUuid || ''
  if (existingUuid) {
    await waitForPaneSettled(tmuxName(id))
    return ensureAgyInputReady(id, { captureImpl, acceptTrustImpl, pauseImpl })
  }
  const logFile = path.join(config.harness.agySessionsDir, id, 'cli.log')
  const deadline = Date.now() + timeoutMs
  let fpath = null
  let trustAcceptedAt = 0
  while (Date.now() < deadline) {
    if (!isActiveImpl(id)) return false
    if (agyTrustDialogShown(captureImpl(id))) {
      // Fallback when settings.json could not be written: confirm the preselected "Yes, I trust this folder".
      if (Date.now() - trustAcceptedAt > 2000) { acceptTrustImpl(id); trustAcceptedAt = Date.now() }
      await pauseImpl(pollMs)
      continue
    }
    if (!fpath) {
      try {
        const uuid = agyConversationFromLog(fs.readFileSync(logFile, 'utf8'))
        if (uuid) fpath = agyTranscriptPath(config.harness.agyBrainDir, uuid)
      } catch {}
    }
    if (fpath && isAgyReadyInTranscript(fpath)) {
      await pauseImpl(settleMs) // give TUI a beat to redraw input box after FEATHER_READY
      if (agyTrustDialogShown(captureImpl(id))) continue
      return true
    }
    await pauseImpl(pollMs)
  }
  return false
}

export default {
  id: 'agy',
  binary: 'agy',
  label: 'Antigravity',
  color: '#facc15',
  capabilities: { tmux: true, streaming: false, modelFlag: true },

  transcriptPath(_sessionId, entry, config) {
    const uuid = entry?.externalId || entry?.agyUuid
    if (!uuid) return null
    const fpath = agyTranscriptPath(config.harness.agyBrainDir, uuid)
    return fs.existsSync(fpath) ? fpath : null
  },

  spawn(opts) { launchAgy(opts) },
  resume(opts) { launchAgy(opts) },
  waitUntilReady: waitForAgyReady,
  ensureInputReady: ensureAgyInputReady,
  isStandbyHealthy: (id) => !agyTrustDialogShown(tmuxCapture(id)),

  parseLine(line) {
    try {
      const d = JSON.parse(line)
      if (!Number.isInteger(d.step_index)) return null
      const base = { uuid: `agy:${d.step_index}`, timestamp: d.created_at }
      if (d.type === 'USER_INPUT') {
        const text = agyUserText(d.content)
        if (!text || agyIsInstructions(text)) return null
        return { ...base, role: 'user', content: [{ type: 'text', text }] }
      }
      if (d.type === 'PLANNER_RESPONSE') {
        const calls = Array.isArray(d.tool_calls) ? d.tool_calls : []
        const text = typeof d.content === 'string' ? d.content : ''
        if (!calls.length && text.trim() === READY_REPLY) return null
        const blocks = []
        if (typeof d.thinking === 'string' && d.thinking.trim()) blocks.push({ type: 'thinking', thinking: d.thinking })
        if (text.trim()) blocks.push({ type: 'text', text })
        calls.forEach((call, i) => blocks.push({
          type: 'tool_use',
          id: `agy-${d.step_index + 1 + i}`,
          name: call?.name || 'tool',
          input: call?.args ?? {},
        }))
        if (!blocks.length) return null
        return { ...base, role: 'assistant', content: blocks, ...(text.trim() && !calls.length ? { turnEnd: true } : {}) }
      }
      if (d.type === 'GENERIC') {
        const text = agyToolResultText(d.content)
        const media = Array.isArray(d.media)
          ? d.media.filter(m => m && typeof m.uri === 'string' && m.uri && (!m.mime_type || /^image\//i.test(m.mime_type)))
          : []
        const content = media.length
          ? [
              ...(text ? [{ type: 'text', text }] : []),
              ...media.map(m => ({ type: 'image_file', path: m.uri, mimeType: m.mime_type || 'image/png' })),
            ]
          : text
        return {
          ...base, role: 'user',
          content: [{ type: 'tool_result', tool_use_id: `agy-${d.step_index}`, content, is_error: d.status === 'ERROR' }],
        }
      }
      return null
    } catch { return null }
  },

  // Text that was typed into this chat, for delivery receipts. AGY can put
  // several queued messages into one USER_INPUT, one per line.
  userInputTexts(line) {
    let d
    try { d = JSON.parse(line) } catch { return [] }
    if (d?.type !== 'USER_INPUT') return []
    const text = agyUserText(d.content)
    return text && !agyIsInstructions(text) ? [text] : []
  },

  messageTimestampMs(d) {
    if ((d?.type === 'USER_INPUT' || d?.type === 'PLANNER_RESPONSE') && d.created_at) {
      const t = Date.parse(d.created_at)
      return Number.isNaN(t) ? null : t
    }
    return null
  },

  extractMeta(buf) {
    let title = null
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line) continue
      try {
        const d = JSON.parse(line)
        if (d.type !== 'USER_INPUT') continue
        const text = agyUserText(d.content)
        if (text && !agyIsInstructions(text)) { title = text.slice(0, 200); break }
      } catch {}
    }
    return { cwd: '', title, isWorker: false }
  },

  discoverOnDisk(meta, config) {
    const out = []
    for (const [id, entry] of Object.entries(meta)) {
      const uuid = entry?.externalId || entry?.agyUuid
      if (entry?.agent !== 'agy' || !uuid) continue
      const fpath = agyTranscriptPath(config.harness.agyBrainDir, uuid)
      try {
        const stat = fs.statSync(fpath)
        if (stat.size < 50) continue
        out.push({ id, externalId: uuid, fpath, mtimeMs: stat.mtimeMs, size: stat.size, agent: 'agy' })
      } catch {}
    }
    return out
  },

  parseUsage(text, sessionId) {
    const events = []
    for (const line of typeof text === 'string' ? text.split('\n') : text) {
      if (!line || !line.includes('PLANNER_RESPONSE')) continue
      let d
      try { d = JSON.parse(line) } catch { continue }
      if (d.type !== 'PLANNER_RESPONSE') continue
      const at = Date.parse(d.created_at)
      if (!Number.isFinite(at)) continue
      // Antigravity writes the counts on the record itself; older builds nested them.
      const u = d.usage || d.token_usage || d
      events.push({
        at, harness: 'agy', provider: 'google', model: d.model || 'antigravity',
        sessionId, cwd: null,
        input: Number(u.input_tokens || u.prompt_tokens) || 0,
        output: Number(u.output_tokens || u.completion_tokens) || 0,
        cacheRead: Number(u.cache_read_tokens || u.cached_tokens) || 0,
        cacheWrite: 0, cost: null,
      })
    }
    return events
  },

  cleanup(sessionId, entry, config) {
    const uuid = entry?.externalId || entry?.agyUuid
    if (uuid) {
      try { fs.rmSync(path.join(config.harness.agyBrainDir, uuid), { recursive: true, force: true }) } catch {}
    }
    try { fs.rmSync(path.join(config.harness.agySessionsDir, sessionId), { recursive: true, force: true }) } catch {}
  },
}
