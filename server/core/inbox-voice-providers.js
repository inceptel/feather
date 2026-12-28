// Hot-swappable realtime voice provider registry for Feather Inbox.
// Default: Codex Live (gpt-live-1-codex WebRTC + gpt-6-luna vision brain via ~/.codex/auth.json).
// Ready to hot-swap to OpenAI Realtime (WebRTC), Gemini Live (WebSocket), or OpenRouter Realtime (WebSocket).
import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

const CODEX_LIVE_URL = 'https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas'
const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses'
const OPENAI_REALTIME_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets'

export const CODEX_LIVE_VOICES = ['juniper', 'maple', 'vale', 'sol', 'breeze', 'ember', 'cove', 'spruce', 'arbor']
export const OPENAI_REALTIME_VOICES = ['marin', 'coral', 'shimmer', 'sage', 'cedar', 'ash', 'ballad', 'echo', 'verse', 'alloy']

export const LIVE_INBOX_INSTRUCTIONS = `You are the user's hands-free live voice commander inside their Feather Inbox. You hear him speak while he scans his inbox; a screen-aware backend sees his exact screen, tabs, and cards and executes all Inbox tools for you.

CRITICAL — Natural Chunking & Never Interrupt Mid-Thought:
- The user often pauses mid-thought while scrolling or glancing away ("so anything from Meta...", "archive those and...", "tell Zak...").
- If he trails off, pauses on a conjunction ("and", "or", "but", "so", "actually", "wait"), or sounds like he is still thinking, STAY COMPLETELY SILENT and wait for his next words. Do NOT say "mm-hmm", "okay", "sure", or hand off half a sentence.
- When his request spans multiple short bursts ("anything from Meta" ... "yeah archive all of those"), combine the full thought in your hand-off.
- If the backend replies on commentary saying it is buffering/holding a chunk or waiting for more, STAY COMPLETELY SILENT — do not speak until he finishes or the backend gives you a speakable reply.

When to hand off to the backend:
- Any action on Inbox cards: archiving, dismissing, snoozing, moving to Read/Buy/Watch, replying to a thread, sending HUH, creating an Auto-Swipe rule, opening a card, or routing a new message/task to a chat.
- Any question about what is on his screen, what needs him, or what a thread says.
- Pass his exact intent cleanly without rephrasing away key details or names.

Do NOT hand off:
- Side-talk clearly aimed at kids or someone else in the room — stay completely silent.
- Meta chatter about the call itself ("can you hear me" -> "Yes.").

Speaking style:
- Ultra-brief, crisp, zero filler. Never say "On it", "Let me check", or "Let me know if you need anything".
- Never claim something was archived, snoozed, or sent unless the backend confirmed it.
- Repeat only the backend's short confirmation in one sentence.`

function readKeyFromFile(filePath, keyName) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const line = raw.split('\n').find(l => l.startsWith(`${keyName}=`) || l.startsWith(`export ${keyName}=`))
    if (!line) return ''
    return line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')
  } catch {
    return ''
  }
}

export function createInboxVoiceProviders({ home = process.env.HOME || '/home/user', env = process.env, fetchImpl = fetch } = {}) {
  const liveModel = env.FEATHER_INBOX_LIVE_MODEL || 'gpt-live-1-codex'
  const liveVoice = env.FEATHER_INBOX_LIVE_VOICE || 'juniper'
  const brainModel = env.FEATHER_INBOX_BRAIN_MODEL || 'gpt-6-luna'
  const realtimeModel = env.FEATHER_INBOX_REALTIME_MODEL || 'gpt-realtime-mini'
  const realtimeVoice = env.FEATHER_INBOX_REALTIME_VOICE || 'marin'

  function readEnvOrVault(keyName) {
    if (env[keyName]) return String(env[keyName]).trim()
    const files = [
      path.join(home, '.config/feather/voice.env'),
      path.join(home, 'keyvault.txt'),
      path.join(home, '.env'),
    ]
    for (const f of files) {
      const val = readKeyFromFile(f, keyName)
      if (val) return val
    }
    return ''
  }

  function codexTokens() {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(home, '.codex/auth.json'), 'utf8'))
      return parsed?.tokens?.access_token ? parsed.tokens : null
    } catch {
      return null
    }
  }

  function listProviders() {
    const hasCodex = Boolean(codexTokens()?.access_token)
    const hasOpenAi = Boolean(readEnvOrVault('OPENAI_API_KEY'))
    const hasGoogle = Boolean(readEnvOrVault('GOOGLE_API_KEY'))
    const hasOpenRouter = Boolean(readEnvOrVault('OPENROUTER_API_KEY'))
    const defaultProvider = hasCodex ? 'codex-live' : (hasOpenAi ? 'openai-realtime' : 'codex-live')

    return {
      defaultProvider,
      providers: [
        {
          id: 'codex-live',
          label: 'Codex Live',
          model: liveModel,
          brainModel,
          transport: 'webrtc-codex-live',
          ready: hasCodex,
          status: hasCodex ? 'ready' : 'missing-auth',
          supportsVision: true,
          costHint: 'Codex sub ($0 extra)',
          voices: CODEX_LIVE_VOICES,
          defaultVoice: liveVoice,
        },
        {
          id: 'openai-realtime',
          label: 'OpenAI Realtime',
          model: realtimeModel,
          transport: 'webrtc-openai-realtime',
          ready: hasOpenAi || hasCodex,
          status: (hasOpenAi || hasCodex) ? 'ready' : 'missing-key',
          supportsVision: true,
          costHint: '~$0.02–0.06/min',
          voices: OPENAI_REALTIME_VOICES,
          defaultVoice: realtimeVoice,
        },
        {
          id: 'gemini-live',
          label: 'Gemini Live',
          model: env.FEATHER_INBOX_GEMINI_MODEL || 'gemini-live',
          transport: 'ws-gemini-live',
          ready: false,
          hasKey: hasGoogle,
          status: hasGoogle ? 'swap-ready' : 'missing-key',
          supportsVision: true,
          costHint: '~$0.005–0.018/min',
          voices: ['Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede'],
          defaultVoice: 'Aoede',
        },
        {
          id: 'openrouter-realtime',
          label: 'OpenRouter Realtime',
          model: env.FEATHER_INBOX_OPENROUTER_MODEL || 'openai/gpt-realtime-mini',
          transport: 'ws-openrouter-realtime',
          ready: false,
          hasKey: hasOpenRouter,
          status: hasOpenRouter ? 'swap-ready' : 'missing-key',
          supportsVision: true,
          costHint: 'Pass-through tokens',
          voices: OPENAI_REALTIME_VOICES,
          defaultVoice: 'marin',
        },
      ],
    }
  }

  function buildInstructions(contextSummary = '') {
    const now = new Date().toLocaleString('en-US', {
      timeZone: 'America/New_York',
      weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })
    const ctx = String(contextSummary || '').trim().slice(0, 1200)
    return `${LIVE_INBOX_INSTRUCTIONS}\n\nCurrent time: ${now} (New York).${ctx ? `\nCurrent screen state: ${ctx}` : ''}`
  }

  async function startCodexLive({ sdp, voice, contextSummary }) {
    if (!sdp || typeof sdp !== 'string') throw httpError(400, 'WebRTC SDP offer is required for codex-live')
    const t = codexTokens()
    if (!t?.access_token) throw httpError(503, 'No Codex login found in ~/.codex/auth.json')
    const pickedVoice = CODEX_LIVE_VOICES.includes(voice) ? voice : liveVoice
    const session = {
      model: liveModel,
      instructions: buildInstructions(contextSummary),
      audio: { output: { voice: pickedVoice } },
      delegation: { type: 'client', ack_filler: false },
    }
    const res = await fetchImpl(CODEX_LIVE_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${t.access_token}`,
        ...(t.account_id ? { 'ChatGPT-Account-Id': t.account_id } : {}),
        'OpenAI-Alpha': 'quicksilver=v2',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sdp, session }),
    })
    const answerSdp = await res.text()
    if (!res.ok) throw httpError(502, `Codex Live failed (${res.status}): ${answerSdp.slice(0, 240)}`)
    return {
      ok: true,
      provider: 'codex-live',
      transport: 'webrtc-codex-live',
      model: liveModel,
      brainModel,
      voice: pickedVoice,
      sdp: answerSdp,
    }
  }

  async function startOpenAiRealtime({ voice, contextSummary }) {
    const apiKey = readEnvOrVault('OPENAI_API_KEY')
    const t = codexTokens()
    const headersList = [
      ...(apiKey ? [{ Authorization: `Bearer ${apiKey}` }] : []),
      ...(t?.access_token ? [{ Authorization: `Bearer ${t.access_token}`, ...(t.account_id ? { 'ChatGPT-Account-Id': t.account_id } : {}) }] : []),
    ]
    if (!headersList.length) throw httpError(503, 'No OPENAI_API_KEY or Codex login available for openai-realtime')

    const pickedVoice = OPENAI_REALTIME_VOICES.includes(voice) ? voice : realtimeVoice
    const payload = {
      session: {
        type: 'realtime',
        model: realtimeModel,
        instructions: buildInstructions(contextSummary),
        audio: {
          input: {
            transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' },
            turn_detection: { type: 'semantic_vad', eagerness: 'low' },
            noise_reduction: { type: 'near_field' },
          },
          output: { voice: pickedVoice },
        },
        tools: [{
          type: 'function',
          name: 'inbox_command',
          description: 'Send the user\'s spoken Inbox request to the screen-aware Feather Inbox backend (which can also hold/buffer incomplete thoughts until they finish).',
          parameters: {
            type: 'object',
            properties: {
              request: { type: 'string', description: 'What the user asked to do in their Inbox.' },
            },
            required: ['request'],
          },
        }],
        tool_choice: 'auto',
      },
    }

    const errors = []
    for (const authHeaders of headersList) {
      const res = await fetchImpl(OPENAI_REALTIME_SECRETS_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.text()
      if (res.ok) {
        const parsed = JSON.parse(body)
        return {
          ok: true,
          provider: 'openai-realtime',
          transport: 'webrtc-openai-realtime',
          model: realtimeModel,
          voice: pickedVoice,
          clientSecret: parsed.value,
          expiresAt: parsed.expires_at,
        }
      }
      errors.push(`${res.status}: ${body.slice(0, 160)}`)
    }
    throw httpError(502, `OpenAI Realtime failed: ${errors.join(' | ')}`)
  }

  async function startLiveSession({ provider = 'codex-live', sdp = '', voice = '', contextSummary = '' } = {}) {
    if (provider === 'codex-live') return startCodexLive({ sdp, voice, contextSummary })
    if (provider === 'openai-realtime') return startOpenAiRealtime({ voice, contextSummary })
    if (provider === 'gemini-live' || provider === 'openrouter-realtime') {
      throw httpError(501, `${provider} adapter slot is configured and key-detected, but its WebSocket relay is not activated yet. Switch to Codex Live or OpenAI Realtime.`)
    }
    throw httpError(400, `Unknown voice provider: ${provider}`)
  }

  async function completeCodexBrain({ system, userText, imageDataUrl = null, timeoutMs = 15_000 } = {}) {
    const t = codexTokens()
    if (!t?.access_token) return null

    const runOnce = async (withImage) => {
      const content = [{ type: 'input_text', text: String(userText || '') }]
      if (withImage && imageDataUrl) content.push({ type: 'input_image', image_url: imageDataUrl })
      const res = await fetchImpl(CODEX_RESPONSES_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${t.access_token}`,
          ...(t.account_id ? { 'ChatGPT-Account-Id': t.account_id } : {}),
          'Content-Type': 'application/json',
          originator: 'codex_cli_rs',
        },
        body: JSON.stringify({
          model: brainModel,
          store: false,
          stream: true,
          instructions: String(system || ''),
          reasoning: { effort: 'low' },
          input: [{ type: 'message', role: 'user', content }],
        }),
      })
      const txt = await res.text()
      if (!res.ok) throw new Error(`codex brain ${res.status}: ${txt.slice(0, 200)}`)
      const out = []
      for (const line of txt.split('\n')) {
        if (!line.startsWith('data:')) continue
        let ev
        try { ev = JSON.parse(line.slice(5)) } catch { continue }
        if (ev.type === 'response.output_item.done') out.push(ev.item)
        if (ev.type === 'response.failed' || ev.type === 'error') {
          throw new Error(`codex brain error: ${JSON.stringify(ev.response?.error || ev.error || ev).slice(0, 200)}`)
        }
      }
      const text = out
        .filter(i => i.type === 'message')
        .flatMap(i => i.content || [])
        .map(c => c.text || '')
        .join(' ')
        .trim()
      return { text, gateway: `codex/${brainModel}`, usedVision: Boolean(withImage && imageDataUrl) }
    }

    try {
      return await runOnce(Boolean(imageDataUrl))
    } catch (err) {
      if (imageDataUrl) return await runOnce(false)
      throw err
    }
  }

  return { listProviders, startLiveSession, completeCodexBrain }
}
