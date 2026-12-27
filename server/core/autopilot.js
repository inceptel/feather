import { autopilotContinuationPrompt } from '../prompts.js'

const BLOCKED_RE = /(?:^|\n)(?:RALPH_)?BLOCKED:\s*(.+?)\s*$/i
const DONE_RE = /(?:^|\n)(?:RALPH_COMPLETE|DONE):\s*(.+?)\s*$/i

export function parseAutopilotBoundary(text) {
  const s = String(text || '')
  const blocked = s.match(BLOCKED_RE)?.[1]?.slice(0, 500) || null
  const done = s.match(DONE_RE)?.[1]?.slice(0, 500) || null
  return { blocked, done }
}

/**
 * Single-generation Autopilot controller.
 * One monotonic `generation` integer fences every pending callback cleanly.
 */
export function createAutopilot({ chatsState, sendToChat, onStateChange = () => {}, delayMs = 1500, maxIterations = 50 }) {
  const timers = new Map()

  function cancelTimer(id) {
    const t = timers.get(id)
    if (t) { clearTimeout(t); timers.delete(id) }
  }

  function getState(id) {
    const ap = chatsState.read()[id]?.autopilot
    return ap || { enabled: false, generation: 0, status: 'idle', iteration: 0, objective: '', reason: null }
  }

  function start(id, { objective = '', maxIterations: capOverride } = {}) {
    cancelTimer(id)
    const cap = Number.isInteger(capOverride) && capOverride >= 0 ? capOverride : maxIterations
    let nextAp
    chatsState.update(meta => {
      const cur = meta[id] || {}
      const prev = cur.autopilot || { generation: 0, iteration: 0 }
      nextAp = {
        enabled: true,
        generation: (prev.generation || 0) + 1,
        status: 'working',
        iteration: 0,
        maxIterations: cap,
        objective: objective || prev.objective || '',
        reason: null,
        updatedAt: new Date().toISOString(),
      }
      return { ...meta, [id]: { ...cur, autopilot: nextAp } }
    })
    onStateChange(id, nextAp)
    return nextAp
  }

  function stop(id, { status = 'stopped', reason = null } = {}) {
    cancelTimer(id)
    let nextAp
    chatsState.update(meta => {
      const cur = meta[id]
      if (!cur) return meta
      const prev = cur.autopilot || { generation: 0, iteration: 0 }
      nextAp = {
        ...prev,
        enabled: false,
        generation: (prev.generation || 0) + 1,
        status,
        reason,
        updatedAt: new Date().toISOString(),
      }
      return { ...meta, [id]: { ...cur, autopilot: nextAp } }
    })
    if (nextAp) onStateChange(id, nextAp)
    return nextAp || getState(id)
  }

  // Truthful boot recovery: check latest transcript text for DONE/BLOCKED first;
  // otherwise mark stalled and wait for a manual tap (never auto-nudge on restart).
  function recoverOnBoot(readLastAssistantText = () => '') {
    const meta = chatsState.read()
    let recovered = 0
    for (const [id, entry] of Object.entries(meta)) {
      if (!entry?.autopilot?.enabled) continue
      recovered++
      let tail = ''
      try { tail = readLastAssistantText(id) || '' } catch {}
      const { blocked, done } = parseAutopilotBoundary(tail)
      if (blocked) stop(id, { status: 'blocked', reason: blocked })
      else if (done) stop(id, { status: 'done', reason: done })
      else stop(id, { status: 'stalled', reason: 'Server restarted — tap Keep working to resume' })
    }
    return recovered
  }

  function onTurnEnd(id, finalText) {
    const ap = getState(id)
    if (!ap.enabled) return
    const { blocked, done } = parseAutopilotBoundary(finalText)
    if (blocked) { stop(id, { status: 'blocked', reason: blocked }); return }
    if (done) { stop(id, { status: 'done', reason: done }); return }

    const cap = Number.isInteger(ap.maxIterations) ? ap.maxIterations : maxIterations
    const nextIter = (ap.iteration || 0) + 1
    if (cap > 0 && nextIter > cap) {
      stop(id, { status: 'blocked', reason: `Reached autopilot limit (${cap} iterations) — tap Keep working to continue` })
      return
    }

    cancelTimer(id)
    const gen = ap.generation
    const timer = setTimeout(async () => {
      timers.delete(id)
      const latest = getState(id)
      if (!latest.enabled || latest.generation !== gen) return
      try {
        const res = await sendToChat(id, autopilotContinuationPrompt(nextIter), {
          maySend: () => {
            const cur = getState(id)
            return cur.enabled && cur.generation === gen
          },
        })
        if (res?.cancelled) return
        chatsState.update(meta => {
          const cur = meta[id]
          if (!cur?.autopilot || cur.autopilot.generation !== gen) return meta
          return { ...meta, [id]: { ...cur, autopilot: { ...cur.autopilot, iteration: nextIter, status: 'working', updatedAt: new Date().toISOString() } } }
        })
        onStateChange(id, getState(id))
      } catch (err) {
        stop(id, { status: 'error', reason: err.message })
      }
    }, delayMs)
    timer.unref?.()
    timers.set(id, timer)
  }

  function closeAll() {
    for (const id of [...timers.keys()]) cancelTimer(id)
  }

  return { getState, start, stop, recoverOnBoot, onTurnEnd, closeAll }
}

// The assistant's last text in the current turn, from a chat's latest messages.
export function lastAssistantText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    // Stop at a real user turn: never replay a stale DONE/BLOCKED from an earlier turn!
    const isUserPrompt = m.role === 'user' && !(m.content || []).every(b => b.type === 'tool_result')
    if (isUserPrompt) return ''
    if (m.role === 'assistant') {
      const text = (m.content || []).filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n').trim()
      if (text) return text
    }
  }
  return ''
}
