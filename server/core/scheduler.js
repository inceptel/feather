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

function normalizeRule(input) {
  if (!isRecord(input)) throw httpError(400, 'rule must be an object')
  const id = String(input.id || '').trim()
  if (!RULE_ID_RE.test(id)) throw httpError(400, 'invalid rule id (use lowercase letters, digits, /, -, _)')
  const kind = input.kind || input.target?.kind
  if (!['command', 'chat'].includes(kind)) throw httpError(400, 'kind must be "command" or "chat"')
  const every = input.every ? parseDuration(input.every) : null
  const cron = typeof input.cron === 'string' && input.cron.trim() ? input.cron.trim() : null
  if (!every && !cron) throw httpError(400, 'rule requires "every" or "cron"')
  if (cron) { try { new Cron(cron, { timezone: 'UTC' }) } catch (e) { throw httpError(400, `invalid cron: ${e.message}`) } }
  const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? path.resolve(input.cwd.trim()) : null
  if (!cwd) throw httpError(400, 'cwd is required')
  const base = {
    id, kind, cwd, every, cron,
    enabled: input.enabled !== false,
    timeoutMs: parseDuration(input.timeoutMs) || 30 * 60_000,
    maxRunsPerHour: Number.isInteger(input.maxRunsPerHour) ? Math.min(60, Math.max(1, input.maxRunsPerHour)) : 6,
    note: typeof input.note === 'string' ? input.note.slice(0, 300) : '',
  }
  if (kind === 'command') {
    const command = String(input.command || input.target?.command || '').trim()
    if (!command) throw httpError(400, 'command is required')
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
  const anchor = Date.parse(rt.lastRunAt || '') || bootAt
  if (rule.cron) return new Cron(rule.cron, { timezone: 'UTC' }).nextRun(new Date(anchor))?.getTime() || null
  return rule.every ? anchor + rule.every : null
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

export function createScheduler({ file, runsFile, logsDir, runChatRule, onRunFinished = () => {} }) {
  const bootAt = Date.now()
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
    return Object.values(doc.rules).map(rule => {
      const rt = doc.runtime?.[rule.id] || {}
      const active = (doc.active || []).find(r => r.ruleId === rule.id) || null
      const due = nextDueAt(rule, rt, bootAt)
      return { ...rule, runtime: { ...rt, nextDueAt: due ? new Date(due).toISOString() : null, running: active } }
    })
  }

  function upsertRule(input) {
    const rule = normalizeRule(input)
    state.update(doc => ({ ...doc, rules: { ...doc.rules, [rule.id]: rule } }))
    return rule
  }

  function deleteRule(id) {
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
      const rt = { ...(doc.runtime?.[id] || {}), ...(enabled ? { paused: false, consecutiveFailures: 0 } : {}) }
      return { ...doc, rules: { ...doc.rules, [id]: { ...rule, enabled } }, runtime: { ...(doc.runtime || {}), [id]: rt } }
    })
  }

  function launchCommand(rule, run) {
    const cmdPath = path.isAbsolute(rule.command) ? rule.command : path.join(rule.cwd, rule.command)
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
    const startedAt = new Date().toISOString()
    const run = { runId, ruleId: id, kind: rule.kind, startedAt, reason }
    state.update(cur => {
      const prevRt = cur.runtime?.[id] || {}
      const recent = [...(prevRt.recentStarts || []).filter(t => Date.now() - Date.parse(t) < 3_600_000), startedAt]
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
        const res = await runChatRule(rule, run)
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
    const finishedAt = new Date().toISOString()
    state.update(doc => {
      closed = (doc.active || []).find(r => r.runId === runId)
      if (!closed) return doc
      const prevRt = doc.runtime?.[closed.ruleId] || {}
      const failures = outcome === 'done' ? 0 : (prevRt.consecutiveFailures || 0) + 1
      const paused = failures >= MAX_FAILURES
      return {
        ...doc,
        active: doc.active.filter(r => r.runId !== runId),
        runtime: {
          ...(doc.runtime || {}),
          [closed.ruleId]: { ...prevRt, lastOutcome: outcome, lastFinishedAt: finishedAt, lastDetail: detail, consecutiveFailures: failures, ...(paused ? { paused: true } : {}) },
        },
      }
    })
    if (closed) {
      const record = { ...closed, outcome, detail, finishedAt }
      appendRunLog(record)
      onRunFinished(record)
    }
  }

  function tick(checkChatStatus = () => 'running') {
    const now = Date.now()
    const doc = state.read()
    // 1. Reap/complete active runs
    for (const run of doc.active || []) {
      const rule = doc.rules[run.ruleId]
      const timeout = rule?.timeoutMs || 30 * 60_000
      if (now - Date.parse(run.startedAt) >= timeout) {
        if (run.command?.pid && pidAlive(run.command.pid)) { try { process.kill(-run.command.pid, 'SIGTERM') } catch {} }
        finishRun(run.runId, 'timeout', 'timed out')
        continue
      }
      if (run.kind === 'command' && run.command) {
        let code = ''
        try { code = fs.readFileSync(run.command.exitFile, 'utf8').trim() } catch {}
        if (code !== '') finishRun(run.runId, code === '0' ? 'done' : 'failed', readCommandTail(run.command.logFile))
        else if (!pidAlive(run.command.pid)) finishRun(run.runId, 'failed', readCommandTail(run.command.logFile) || 'exited without code')
      } else if (run.kind === 'chat' && run.sessionId) {
        const st = checkChatStatus(run)
        if (st === 'done' || st === 'failed') finishRun(run.runId, st)
      }
    }
    // 2. Launch due rules (after 60s boot grace)
    if (now - bootAt < 60_000) return
    const latest = state.read()
    let launched = 0
    for (const rule of Object.values(latest.rules)) {
      if (launched >= 2) break
      if (!rule.enabled) continue
      const rt = latest.runtime?.[rule.id] || {}
      if (rt.paused || (latest.active || []).some(r => r.ruleId === rule.id)) continue
      const recent = (rt.recentStarts || []).filter(t => now - Date.parse(t) < 3_600_000)
      if (recent.length >= rule.maxRunsPerHour) continue
      const due = nextDueAt(rule, rt, bootAt)
      if (due && now >= due) {
        launched++
        void runNow(rule.id, rule.cron ? `cron ${rule.cron}` : 'interval').catch(e => console.warn(`[scheduler] ${rule.id}: ${e.message}`))
      }
    }
  }

  function onSessionTurnEnd(sessionId, detail = '') {
    if (!sessionId) return
    const active = state.read().active || []
    for (const run of active) {
      if (run.kind === 'chat' && run.sessionId === sessionId) {
        finishRun(run.runId, 'done', String(detail || '').slice(0, 300))
      }
    }
  }

  return { listRules, upsertRule, deleteRule, setEnabled, runNow, finishRun, onSessionTurnEnd, recentRuns, tick }
}
