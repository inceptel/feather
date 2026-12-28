import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Cron } from 'croner'
import { createJsonState, isRecord } from '../state.js'
import { httpError } from '../config.js'
import { isSupportedAgent } from '../harnesses/index.js'

const RULE_ID_RE = /^[a-z0-9][a-z0-9/_-]{1,63}$/
const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i
const UNITS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }
const MAX_FAILURES = 5

export function parseDuration(val) {
  if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? Math.floor(val) : null
  const m = DURATION_RE.exec(String(val ?? '').trim())
  if (!m) return null
  return Math.round(Number(m[1]) * UNITS[(m[2] || 'm').toLowerCase()]) || null
}

function resolveCommandPath(cwd, command) {
  if (path.isAbsolute(command)) return path.resolve(command)
  const resolvedCwd = path.resolve(cwd)
  const resolvedCmd = path.resolve(resolvedCwd, command)
  if (resolvedCmd !== resolvedCwd && !resolvedCmd.startsWith(resolvedCwd + path.sep)) {
    throw httpError(400, `command path escapes cwd: ${command}`)
  }
  return resolvedCmd
}

function assertNoCycle(rulesMap, startId, afterId) {
  let cur = afterId
  const seen = new Set([startId])
  while (cur) {
    if (seen.has(cur)) throw httpError(400, `cyclic "after" chain involving ${cur}`)
    seen.add(cur)
    cur = rulesMap[cur]?.after || null
  }
}

function normalizeRule(input, existingRules = {}) {
  if (!isRecord(input)) throw httpError(400, 'rule must be an object')
  const id = String(input.id || '').trim()
  if (!RULE_ID_RE.test(id)) throw httpError(400, 'invalid rule id (use lowercase letters, digits, /, -, _)')
  const kind = input.kind || input.target?.kind
  if (!['command', 'chat'].includes(kind)) throw httpError(400, 'kind must be "command" or "chat"')
  const every = input.every ? parseDuration(input.every) : null
  const cron = typeof input.cron === 'string' && input.cron.trim() ? input.cron.trim() : null
  const after = typeof input.after === 'string' && input.after.trim() ? input.after.trim() : null
  if (!every && !cron && !after) throw httpError(400, 'rule requires "every", "cron", or "after"')
  if (cron) { try { new Cron(cron, { timezone: 'UTC' }) } catch (e) { throw httpError(400, `invalid cron: ${e.message}`) } }
  if (after) {
    if (!RULE_ID_RE.test(after)) throw httpError(400, `invalid after rule id: ${after}`)
    assertNoCycle(existingRules, id, after)
  }
  const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? path.resolve(input.cwd.trim()) : null
  if (!cwd) throw httpError(400, 'cwd is required')
  const when = isRecord(input.when) ? input.when : null
  const base = {
    id, kind, cwd, every, cron, after, when,
    enabled: input.enabled !== false,
    timeoutMs: parseDuration(input.timeoutMs) || 30 * 60_000,
    maxRunsPerHour: Number.isInteger(input.maxRunsPerHour) ? Math.min(60, Math.max(1, input.maxRunsPerHour)) : 6,
    note: typeof input.note === 'string' ? input.note.slice(0, 300) : '',
  }
  if (kind === 'command') {
    const command = String(input.command || input.target?.command || '').trim()
    if (!command) throw httpError(400, 'command is required')
    resolveCommandPath(cwd, command)
    const args = Array.isArray(input.args || input.target?.args) ? (input.args || input.target?.args).map(String) : []
    return { ...base, command, args }
  }
  const agent = input.agent || input.target?.engine || 'claude'
  if (!isSupportedAgent(agent)) throw httpError(400, `unsupported agent: ${agent}`)
  const prompt = String(input.prompt || '').trim()
  if (!prompt) throw httpError(400, 'prompt is required for chat rule')
  return { ...base, agent, model: String(input.model || '').trim(), sessionId: input.sessionId || null, prompt }
}

function nextDueAt(rule, rt, bootAt) {
  if (!rule.cron && !rule.every) return null
  const anchor = Date.parse(rt.lastRunAt || '') || bootAt
  let base = rule.cron
    ? (new Cron(rule.cron, { timezone: 'UTC' }).nextRun(new Date(anchor))?.getTime() || null)
    : (anchor + rule.every)
  if (base && rt.backoffUntil && rt.backoffUntil > base) base = rt.backoffUntil
  return base
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

export function createScheduler({
  file,
  runsFile,
  logsDir,
  runChatRule,
  onRunFinished = () => {},
  onKillSession = () => {},
  onWrapUpNudge = () => {},
  isSessionIdle = () => true,
  bootGraceMs = 60_000,
  now = Date.now,
}) {
  const bootAt = now()
  const cancelledRuns = new Set()
  const nudgedRuns = new Set()
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 })
  const state = createJsonState({
    file,
    defaultValue: () => ({ rules: {}, runtime: {}, active: [] }),
    validate: d => isRecord(d) && isRecord(d.rules),
  })

  function appendRunLog(entry) {
    fs.mkdirSync(path.dirname(runsFile), { recursive: true })
    fs.appendFileSync(runsFile, JSON.stringify(entry) + '\n')
  }

  function recentRuns(limit = 50) {
    try {
      return fs.readFileSync(runsFile, 'utf8').split('\n').filter(Boolean).slice(-limit).reverse()
        .map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    } catch { return [] }
  }

  function listRules() {
    const doc = state.read()
    const t = now()
    return Object.values(doc.rules).map(rule => {
      const rt = doc.runtime?.[rule.id] || {}
      const active = (doc.active || []).find(r => r.ruleId === rule.id) || null
      const due = nextDueAt(rule, rt, bootAt)
      return {
        ...rule,
        runtime: {
          ...rt,
          nextDueAt: due ? new Date(due).toISOString() : null,
          overdue: Boolean(rule.enabled && !rt.paused && !active && due && t > due + 60_000),
          running: active,
        },
      }
    })
  }

  function upsertRule(input) {
    const existing = state.read().rules
    const rule = normalizeRule(input, existing)
    state.update(doc => ({ ...doc, rules: { ...doc.rules, [rule.id]: rule } }))
    return rule
  }

  function stopRunsForRule(ruleId, detail = 'stopped by user') {
    const doc = state.read()
    for (const run of doc.active || []) {
      if (run.ruleId !== ruleId) continue
      cancelledRuns.add(run.runId)
      if (run.command?.pid && pidAlive(run.command.pid)) { try { process.kill(-run.command.pid, 'SIGTERM') } catch {} }
      if (run.freshSession && run.sessionId) { try { onKillSession(run.sessionId) } catch {} }
      finishRun(run.runId, 'stopped', detail)
    }
  }

  function deleteRule(id) {
    stopRunsForRule(id, 'rule deleted')
    state.update(doc => {
      const rules = { ...doc.rules }
      delete rules[id]
      return { ...doc, rules }
    })
  }

  function setEnabled(id, enabled) {
    state.update(doc => {
      const rule = doc.rules[id]
      if (!rule) throw httpError(404, 'rule not found')
      const rt = { ...(doc.runtime?.[id] || {}), ...(enabled ? { paused: false, consecutiveFailures: 0, backoffUntil: 0 } : {}) }
      return { ...doc, rules: { ...doc.rules, [id]: { ...rule, enabled } }, runtime: { ...(doc.runtime || {}), [id]: rt } }
    })
    if (!enabled) stopRunsForRule(id, 'rule disabled')
  }

  function stopAll() {
    const doc = state.read()
    let stopped = 0
    for (const run of doc.active || []) {
      cancelledRuns.add(run.runId)
      if (run.command?.pid && pidAlive(run.command.pid)) { try { process.kill(-run.command.pid, 'SIGTERM') } catch {} }
      if (run.freshSession && run.sessionId) { try { onKillSession(run.sessionId) } catch {} }
      finishRun(run.runId, 'stopped', 'stopped all')
      stopped++
    }
    return { ok: true, stopped }
  }

  function runMayContinue(runId, ruleId) {
    if (cancelledRuns.has(runId)) return false
    const doc = state.read()
    const rule = doc.rules[ruleId]
    if (!rule || !rule.enabled) return false
    return (doc.active || []).some(r => r.runId === runId)
  }

  function checkWhenCriteria(rule, rt) {
    const w = rule.when
    if (!w) return true
    if (w.idle && rule.sessionId && !isSessionIdle(rule.sessionId)) return false
    if (typeof w.fileChanged === 'string' && w.fileChanged) {
      const target = path.isAbsolute(w.fileChanged) ? w.fileChanged : path.resolve(rule.cwd, w.fileChanged)
      try {
        const stat = fs.statSync(target)
        const lastAt = Date.parse(rt.lastRunAt || '') || 0
        if (stat.mtimeMs <= lastAt) return false
      } catch { return false }
    }
    return true
  }

  function launchCommand(rule, run) {
    const cmdPath = resolveCommandPath(rule.cwd, rule.command)
    fs.accessSync(cmdPath, fs.constants.X_OK)
    const logFile = path.join(logsDir, `${run.runId}.log`)
    const exitFile = path.join(logsDir, `${run.runId}.exit`)
    const child = spawn('/bin/sh', ['-c', '"$0" "$@" >"$FEATHER_RUN_LOG" 2>&1; echo $? >"$FEATHER_RUN_EXIT"', cmdPath, ...rule.args], {
      cwd: rule.cwd,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, FEATHER_RULE_ID: rule.id, FEATHER_RUN_ID: run.runId, FEATHER_RUN_LOG: logFile, FEATHER_RUN_EXIT: exitFile },
    })
    child.unref()
    return { pid: child.pid, logFile, exitFile }
  }

  function readCommandTail(logFile) {
    try {
      const txt = fs.readFileSync(logFile, 'utf8')
      return txt.split('\n').map(l => l.trim()).filter(Boolean).pop()?.slice(0, 300) || ''
    } catch { return '' }
  }

  async function runNow(id, reason = 'manual') {
    const doc = state.read()
    const rule = doc.rules[id]
    if (!rule) throw httpError(404, 'rule not found')
    if ((doc.active || []).some(r => r.ruleId === id)) throw httpError(409, 'rule is already running')

    const runId = randomUUID()
    const startedAt = new Date(now()).toISOString()
    const freshSession = rule.kind === 'chat' && !rule.sessionId
    const run = { runId, ruleId: id, kind: rule.kind, startedAt, reason, freshSession }
    state.update(cur => {
      const prevRt = cur.runtime?.[id] || {}
      const recent = [...(prevRt.recentStarts || []).filter(t => now() - Date.parse(t) < 3_600_000), startedAt]
      return {
        ...cur,
        active: [...(cur.active || []), run],
        runtime: { ...(cur.runtime || {}), [id]: { ...prevRt, lastRunAt: startedAt, lastRunId: runId, recentStarts: recent } },
      }
    })
    try {
      if (rule.kind === 'command') {
        const command = launchCommand(rule, run)
        state.update(cur => ({ ...cur, active: cur.active.map(r => r.runId === runId ? { ...r, command } : r) }))
      } else {
        const maySend = () => !cancelledRuns.has(runId) && (reason === 'manual' ? (state.read().active || []).some(r => r.runId === runId) : runMayContinue(runId, id))
        const res = await runChatRule(rule, run, { maySend })
        if (res?.cancelled) {
          finishRun(runId, 'stopped', 'cancelled before delivery')
          return { ok: false, cancelled: true, runId }
        }
        state.update(cur => ({ ...cur, active: cur.active.map(r => r.runId === runId ? { ...r, sessionId: res.sessionId } : r) }))
      }
      return { ok: true, runId }
    } catch (err) {
      finishRun(runId, 'failed', err.message)
      throw err
    }
  }

  function finishRun(runId, outcome, detail = '') {
    let closed = null
    let rule = null
    const finishedAt = new Date(now()).toISOString()
    nudgedRuns.delete(runId)
    state.update(doc => {
      closed = (doc.active || []).find(r => r.runId === runId)
      if (!closed) return doc
      rule = doc.rules[closed.ruleId] || null
      const prevRt = doc.runtime?.[closed.ruleId] || {}
      const isFailure = outcome !== 'done' && outcome !== 'stopped'
      const failures = outcome === 'done' ? 0 : isFailure ? (prevRt.consecutiveFailures || 0) + 1 : (prevRt.consecutiveFailures || 0)
      const paused = failures >= MAX_FAILURES
      const backoffUntil = isFailure && !paused ? now() + Math.min(3_600_000, 60_000 * (2 ** (failures - 1))) : 0
      return {
        ...doc,
        active: doc.active.filter(r => r.runId !== runId),
        runtime: {
          ...(doc.runtime || {}),
          [closed.ruleId]: { ...prevRt, lastOutcome: outcome, lastFinishedAt: finishedAt, lastDetail: detail, consecutiveFailures: failures, backoffUntil, ...(paused ? { paused: true } : {}) },
        },
      }
    })
    if (closed) {
      cancelledRuns.delete(runId)
      if (closed.freshSession && closed.sessionId && (outcome === 'done' || outcome === 'timeout')) {
        try { onKillSession(closed.sessionId) } catch {}
      }
      const record = { ...closed, outcome, detail, finishedAt }
      appendRunLog(record)
      onRunFinished(record)
      if (outcome === 'done' && rule) {
        const latest = state.read()
        for (const dep of Object.values(latest.rules)) {
          const depRt = latest.runtime?.[dep.id] || {}
          if (dep.enabled && dep.after === rule.id && !depRt.paused && checkWhenCriteria(dep, depRt)) {
            void runNow(dep.id, `after ${rule.id}`).catch(e => console.warn(`[scheduler] chain ${dep.id}: ${e.message}`))
          }
        }
      }
    }
  }

  function tick(checkChatStatus = () => 'running') {
    const t = now()
    const doc = state.read()
    for (const run of doc.active || []) {
      const rule = doc.rules[run.ruleId]
      const timeout = rule?.timeoutMs || 30 * 60_000
      const elapsed = t - Date.parse(run.startedAt)
      // A completion written during a service outage takes precedence
      // over a wrap-up nudge or a timeout on the first tick back.
      if (run.kind === 'chat' && run.sessionId) {
        const st = checkChatStatus(run)
        if (st === 'done' || st === 'failed') {
          finishRun(run.runId, st, st === 'failed' ? 'Chat ended without a recorded completion. Check it before retrying.' : '')
          continue
        }
      }
      if (elapsed >= timeout) {
        if (run.command?.pid && pidAlive(run.command.pid)) { try { process.kill(-run.command.pid, 'SIGTERM') } catch {} }
        finishRun(run.runId, 'timeout', 'timed out')
        continue
      }
      if (run.kind === 'chat' && run.sessionId && timeout >= 240_000 && elapsed >= timeout * 0.75 && !nudgedRuns.has(run.runId)) {
        nudgedRuns.add(run.runId)
        try { onWrapUpNudge(run) } catch {}
      }
      if (run.kind === 'command' && run.command) {
        let code = ''
        try { code = fs.readFileSync(run.command.exitFile, 'utf8').trim() } catch {}
        if (code !== '') {
          const tail = readCommandTail(run.command.logFile)
          finishRun(run.runId, code === '0' ? 'done' : 'failed', code === '0' ? tail : `exit ${code}${tail ? `: ${tail}` : ''}`)
        } else if (!pidAlive(run.command.pid)) {
          finishRun(run.runId, 'failed', readCommandTail(run.command.logFile) || 'exited without code')
        }
      }
    }
    if (t - bootAt < bootGraceMs) return
    const latest = state.read()
    let launched = 0
    for (const rule of Object.values(latest.rules)) {
      if (launched >= 2) break
      if (!rule.enabled || (!rule.every && !rule.cron)) continue
      const rt = latest.runtime?.[rule.id] || {}
      if (rt.paused || (latest.active || []).some(r => r.ruleId === rule.id)) continue
      const recent = (rt.recentStarts || []).filter(ts => t - Date.parse(ts) < 3_600_000)
      if (recent.length >= rule.maxRunsPerHour) continue
      const due = nextDueAt(rule, rt, bootAt)
      if (due && t >= due && checkWhenCriteria(rule, rt)) {
        launched++
        void runNow(rule.id, rule.cron ? `cron ${rule.cron}` : 'interval').catch(e => console.warn(`[scheduler] ${rule.id}: ${e.message}`))
      }
    }
  }

  function onSessionTurnEnd(sessionId, detail = '', event = {}) {
    if (!sessionId) return
    const active = state.read().active || []
    for (const run of active) {
      if (run.kind === 'chat' && run.sessionId === sessionId) {
        const started = Date.parse(run.startedAt)
        if (Date.parse(event.timestamp) < started) continue
        if (Number.isFinite(event.startedAtSeconds) && event.startedAtSeconds < Math.floor(started/1000)) continue
        if (event.aborted) finishRun(run.runId, 'failed', 'The Codex turn was interrupted. Check saved work before retrying.')
        else finishRun(run.runId, 'done', String(detail || '').slice(0, 300))
      }
    }
  }

  return { listRules, upsertRule, deleteRule, setEnabled, stopAll, runNow, finishRun, onSessionTurnEnd, recentRuns, tick, runMayContinue }
}
