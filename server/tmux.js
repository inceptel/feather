import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { exitReason, processFailure, retrySpawnCapacitySync } from './process-retry.js'

export const ALLOWED_KEYS = new Set(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'Space', 'Tab', 'C-c', 'M-a'])

export function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\"'\"'") + "'"
}

export function tmuxName(sessionId) {
  return `feather-${String(sessionId).slice(0, 8)}`
}

// Exact-match tmux targets: session commands take `=name`; pane commands require `=name:` in tmux 3.4+
export function tmuxTarget(sessionId) {
  return `=${tmuxName(sessionId)}`
}

export function tmuxPaneTarget(sessionId) {
  const s = String(sessionId)
  if (s.startsWith('=feather-')) return s.endsWith(':') ? s : `${s}:`
  if (s.startsWith('feather-')) return `=${s}:`
  return `=${tmuxName(sessionId)}:`
}

const launchCommands = new Set(['new-session', 'set-option', 'respawn-pane', 'respawn-window'])
const inputCommands = new Set(['send-keys', 'load-buffer', 'paste-buffer'])
const otherCommands = new Set(['has-session', 'list-sessions', 'kill-session', 'capture-pane', 'display-message', 'if-shell'])

export function tmuxRun(args, opts = {}) {
  try {
    return retrySpawnCapacitySync(() => execFileSync('tmux', args, {
      encoding: 'utf8', ...opts, stdio: ['ignore', 'pipe', 'ignore'],
    }))
  } catch (error) {
    // Arguments can contain a bridge token or a whole prompt. Build a fresh
    // error only after the spawn retry, without the original stack or cause.
    const command = args?.[0]
    const launch = launchCommands.has(command)
    const input = inputCommands.has(command)
    const subcommand = launch || input || otherCommands.has(command) ? command : 'unknown'
    if (launch || input) console.warn(`[tmux] ${subcommand} failed: ${exitReason(error)}`)
    const message = launch ? "Couldn't start this chat. Try again."
      : input ? "Couldn't send to this chat. Try again." : "Couldn't access the terminal. Try again."
    throw Object.assign(new Error(message), { subcommand, ...processFailure(error) })
  }
}

export function tmuxSessionExists(name) {
  try { tmuxRun(['has-session', '-t', `=${name}`]); return true }
  catch { return false }
}

export function tmuxIsActive(sessionId) {
  return tmuxSessionExists(tmuxName(sessionId))
}

export function activeTmuxSessions() {
  const active = new Map()
  try {
    const out = tmuxRun(['list-sessions', '-F', '#{session_name}|#{session_created}'])
    for (const line of out.split('\n')) {
      const [name, created] = line.split('|')
      if (name?.startsWith('feather-')) active.set(name.slice(8), (Number(created) || 0) * 1000)
    }
  } catch { /* tmux server not running */ }
  return active
}

export function tmuxCapture(target) {
  try {
    const screen = tmuxRun(['capture-pane', '-p', '-t', tmuxPaneTarget(target)])
    return screen.trim() ? screen : null
  } catch { return null }
}

// Batch the visible footers of the requested live sessions into one read.
// No history, attachment, keyboard input or resize. The nonce keeps pane
// text from being confused with a boundary between two chats.
export async function captureStatusRows(ids) {
  const out = new Map()
  if (!ids.length) return out
  const marker = randomUUID() + ':'
  const start = '#{?#{>:#{pane_height},12},#{e|-:#{pane_height},12},0}'
  const args = []
  for (const id of ids) {
    const pane = tmuxPaneTarget(id)
    if (args.length) args.push(';')
    args.push('display-message','-p','-t',pane,marker+id,';',
      'capture-pane','-p','-t',pane,'-S',start)
  }
  const data = await new Promise((resolve, reject) => {
    execFile('tmux',args,{ timeout:1200, maxBuffer:1024*1024 },(err,stdout,stderr)=>{
      if (!err) resolve(stdout)
      else if (/can't find (session|pane)|no server running/i.test(stderr)) resolve('')
      else reject(err)
    })
  }).catch(error => {
    console.warn('[models] could not read terminal footers:', exitReason(error))
    return ''
  })
  for (const block of data.split(marker).slice(1)) {
    const nl = block.indexOf('\n')
    const id = block.slice(0,nl)
    if (nl>0 && ids.includes(id)) out.set(id,block.slice(nl+1))
  }
  return out
}

// Plain text of a tmux pane plus up to `lines` rows of history, wrapped rows joined,
// trailing blanks trimmed. Used by the terminal's select-and-copy view (a canvas has no native selection).
export function tmuxCapturePaneText(paneTarget, lines = 2000) {
  const n = Math.max(0, Math.min(10000, Math.floor(Number(lines)) || 0))
  const out = tmuxRun(['capture-pane', '-p', '-J', '-S', `-${n}`, '-t', paneTarget])
  return out.split('\n').map(l => l.trimEnd()).join('\n').replace(/\s+$/, '')
}

export function tmuxCaptureText(sessionId, lines = 2000) {
  return tmuxCapturePaneText(tmuxPaneTarget(sessionId), lines)
}

export const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms))

export async function waitForPaneChange(target, before, timeoutMs, pollMs = 100) {
  if (before === null) { await pause(Math.min(timeoutMs, 400)); return null }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await pause(pollMs)
    const now = tmuxCapture(target)
    if (now === null) return null
    if (now !== before) return true
  }
  return false
}

export async function waitForPaneSettled(target, { timeoutMs = 12_000, minMs = 1200, pollMs = 250 } = {}) {
  const start = Date.now()
  let previous
  while (Date.now() - start < timeoutMs) {
    await pause(pollMs)
    const now = tmuxCapture(target)
    if (now === null) { await pause(Math.max(0, 4000 - (Date.now() - start))); return null }
    if (now === previous && Date.now() - start >= minMs) return true
    previous = now
  }
  return false
}

export function launchInTmux(sessionId, command, cwd, { home = os.homedir(), dismissStartup = false } = {}) {
  const name = tmuxName(sessionId)
  const target = `=${name}`
  const pane = `=${name}:`
  try { tmuxRun(['kill-session', '-t', target]) } catch {}
  const shellCmd = `bash --rcfile ~/.bashrc -ic ${shellQuote(command)}`
  tmuxRun(['new-session', '-d', '-s', name, '-c', cwd || home, '-e', `HOME=${home}`, shellCmd])
  tmuxRun(['set-option', '-t', pane, 'prefix', 'M-a'])
  if (dismissStartup) {
    for (const delay of [3000, 6000]) {
      const timer = setTimeout(() => { try { tmuxRun(['send-keys', '-t', pane, 'Enter']) } catch {} }, delay)
      timer.unref?.()
    }
  }
  return name
}

export function tmuxPaste(target, text, bufferName) {
  const tmp = path.join(os.tmpdir(), `feather3-send-${randomUUID()}.txt`)
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  try {
    tmuxRun(['load-buffer', '-b', bufferName, tmp])
    tmuxRun(['paste-buffer', '-p', '-d', '-b', bufferName, '-t', tmuxPaneTarget(target)])
  } finally {
    try { fs.unlinkSync(tmp) } catch {}
  }
}

export async function deliverToTmux(sessionId, text, {
  maySend = null,
  retryEnter = true,
  runImpl = tmuxRun,
  pasteImpl = tmuxPaste,
  captureImpl = tmuxCapture,
  waitChangeImpl = waitForPaneChange,
  pauseImpl = pause,
} = {}) {
  if (maySend && !maySend()) return { observed: false, submitted: false, cancelled: true }
  const target = tmuxPaneTarget(sessionId)
  const buffer = `feather-${sessionId.slice(0, 8)}`
  const before = captureImpl(target)
  if (maySend && !maySend()) return { observed: false, submitted: false, cancelled: true }

  // When maySend is supplied (autopilot/scheduler), commit guarded paste + Enter synchronously
  // without an async await gap in between so Stop/interrupt can never race between paste and Enter.
  if (maySend) {
    pasteImpl(target, text, buffer)
    runImpl(['send-keys', '-t', target, 'Enter'])
    let submitted = await waitChangeImpl(target, before, 2000)
    if (submitted === false && retryEnter) {
      if (!maySend()) return { observed: false, submitted: true, cancelled: true }
      const mid = captureImpl(target)
      if (!maySend()) return { observed: false, submitted: true, cancelled: true }
      runImpl(['send-keys', '-t', target, 'Enter'])
      submitted = await waitChangeImpl(target, mid, 2000)
    }
    return { observed: submitted === true, submitted: true, cancelled: !maySend() }
  }

  // Interactive user send: paste once, give slow TUIs a beat to render the pasted buffer, then Enter.
  pasteImpl(target, text, buffer)
  const pasted = await waitChangeImpl(target, before, 1500)
  if (pasted === null) await pauseImpl(250)

  let mid = captureImpl(target)
  runImpl(['send-keys', '-t', target, 'Enter'])
  let submitted = await waitChangeImpl(target, mid, 2000)
  if (submitted === false && retryEnter) {
    mid = captureImpl(target)
    runImpl(['send-keys', '-t', target, 'Enter'])
    submitted = await waitChangeImpl(target, mid, 2000)
  }
  return { observed: submitted === true, submitted: true }
}

export function sendTerminalKeys(sessionId, keys) {
  const safe = keys.filter(k => ALLOWED_KEYS.has(k))
  if (!safe.length) throw new Error('no valid terminal keys')
  tmuxRun(['send-keys', '-t', tmuxPaneTarget(sessionId), ...safe])
}

export function interruptTmux(sessionId) {
  tmuxRun(['send-keys', '-t', tmuxPaneTarget(sessionId), 'C-c'])
}

export function killTmux(sessionId) {
  try { tmuxRun(['kill-session', '-t', tmuxTarget(sessionId)]) } catch {}
}

// Cleanup owns a single agent pane, never additional user-created windows.
// Capture its exact identity and activity, then compare again *inside tmux*
// so a new attachment, write, split or replacement can veto the close.
const idleFormat = '#{session_id}|#{session_name}|#{session_created}|#{session_activity}|#{window_activity}|' +
  '#{session_attached}|#{session_windows}|#{window_panes}|#{pane_pid}'

export function killIfStillIdle(sessionId, created, cutoff, unchanged, run = tmuxRun) {
  try {
    const row = run(['display-message', '-p', '-t', tmuxPaneTarget(sessionId), idleFormat]).trim()
    // Only allow typed fields into the tmux format expression and command.
    if (!/^\$\d+\|feather-[a-f0-9]{8}\|\d+\|\d+\|\d+\|0\|1\|1\|[1-9]\d*$/i.test(row)) return false
    const [key, name, born, input, output] = row.split('|')
    if (name !== tmuxName(sessionId) || !Number.isFinite(cutoff) || !(created > 0) ||
        +born * 1000 !== created || created >= cutoff || !(+input > 0) || !(+output > 0) ||
        Math.max(+input, +output) * 1000 >= cutoff || !unchanged()) return false
    return run(['if-shell', '-F', '-t', key + ':', `#{==:${idleFormat},${row}}`,
      `kill-session -t '${key}' ; display-message -p closed`]).trim() === 'closed'
  } catch (e) {
    if (e.exitCode !== 1) console.warn('[reap] tmux check failed:', exitReason(e))
    return false
  }
}
