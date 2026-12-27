import fs from 'node:fs'
import { createJsonState, isRecord } from '../state.js'
import { readCompleteLines } from './transcript-lines.js'

export const DELIVERY_LIMITS = {
  retryAfterMs: 60_000,          // wait this long after a try before the next one
  quietMs: 20_000,               // the recipient's transcript must be still this long before a retry
  giveUpMs: 2 * 60 * 60_000,     // a message this old and still unconfirmed has failed
  maxAttempts: 3,                // pastes per message
  keepMs: 3 * 24 * 60 * 60_000,  // how long a finished receipt stays readable
  tickMs: 5_000,
}

export const postEnvelope = (groupId, seq, fromRole, text) => `[feather-sidecar ${groupId} ${seq} ${fromRole}] ${JSON.stringify(text)}`

// One or more complete sidecar messages, and nothing else.
const ENVELOPES_ONLY = /^(\s*\[feather-sidecar \S+ \d+ \S+\] "(?:[^"\\]|\\.)*")*\s*$/

// True when `input` holds the whole of `sent`. A cut-off copy does not count.
// The text must start a line, or follow other complete sidecar messages on
// that line: AGY can join queued messages with no newline between them. An
// envelope quoted inside another message does not count, because the text
// before it on its line is then an unfinished message, not a complete one.
export function containsSent(input, sent) {
  const hay = String(input).replace(/\r\n/g, '\n')
  const want = String(sent).replace(/\r\n/g, '\n').trim()
  if (!want) return false
  for (let i = hay.indexOf(want); i >= 0; i = hay.indexOf(want, i + 1)) {
    if (ENVELOPES_ONLY.test(hay.slice(hay.lastIndexOf('\n', i - 1) + 1, i))) return true
  }
  return false
}

// Delivery receipts for sidecar posts and peer opening prompts. Each expected
// recipient is recorded before the post is accepted. A receipt becomes
// "delivered" only when the recipient's own transcript shows the text as typed
// input. Until then it is "waiting", and after the limits it is "failed".
export function createSidecarDelivery({
  file, sendToChat, transcriptFor, isIdle, membership, isCommitted,
  now = Date.now, log = (msg) => console.warn(msg), limits = {},
}) {
  const lim = { ...DELIVERY_LIMITS, ...limits }
  const state = createJsonState({ file, defaultValue: {}, validate: isRecord })
  const sending = new Set()    // receipt ids with a send in progress
  const checking = new Set()   // receipt ids with a check in progress
  const unverified = new Set() // receipts from before this process started, not yet checked against the thread
  const scanned = new Map()    // receipt id -> { path, offset } already read without a match
  const logged = new Set()
  let timer = null

  const logOnce = (key, msg) => { if (!logged.has(key)) { logged.add(key); log(msg) } }
  const get = (id) => state.read()[id] || null
  const patch = (id, fields) => state.update(all => all[id] ? { ...all, [id]: { ...all[id], ...fields } } : all)
  const what = (d) => d.kind === 'opening' ? `the opening prompt for "${d.to}"` : `message #${d.seq} to "${d.to}"`

  function fileSize(fpath) {
    try { return fs.statSync(fpath).size }
    catch (err) { if (err.code === 'ENOENT') return 0; throw err }
  }

  // Record the expected recipients. This throws if the record cannot be written,
  // so the caller does not accept a post it cannot follow up.
  function track(items) {
    const t = now()
    const records = items.map(item => {
      const fpath = transcriptFor(item.sessionId)?.path || null
      const id = `${item.groupId}:${item.kind === 'opening' ? 'opening' : item.seq}:${item.sessionId}`
      return { ...item, id, status: 'waiting', attempts: 0, createdAt: t, lastAttemptAt: t, tpath: fpath, offset: fpath ? fileSize(fpath) : 0 }
    })
    state.update(all => ({ ...all, ...Object.fromEntries(records.map(r => [r.id, r])) }))
    return records.map(r => r.id)
  }

  function drop(ids) {
    for (const id of ids) scanned.delete(id)
    state.update(all => { const next = { ...all }; for (const id of ids) delete next[id]; return next })
  }

  function settle(id, status, reason = '') {
    scanned.delete(id)
    state.update(all => {
      if (all[id]?.status !== 'waiting') return all
      const { text: _text, ...rest } = all[id]
      return { ...all, [id]: { ...rest, status, doneAt: now(), ...(reason ? { reason } : {}) } }
    })
  }

  // Mark a receipt failed, log it, and tell the sender once if it is still in the group.
  // The notice wakes a sleeping sender: a lost message is worth a turn.
  function fail(id, reason) {
    const d = get(id)
    if (d?.status !== 'waiting') return
    settle(id, 'failed', reason)
    log(`[sidecar] ${what(d)} in group ${d.groupId} failed: ${reason}`)
    if (!d.senderId || d.senderId === d.sessionId || membership(d.groupId, d.senderId) !== 'member') return
    const next = d.kind === 'opening'
      ? `"${d.to}" has no instructions yet. Post its task to it, or remove it and add it again.`
      : `The text is still in the thread: sidecar read --group ${d.groupId}`
    const notice = `[feather-sidecar ${d.groupId} notice] Feather could not confirm that ${what(d)} arrived (${reason}). ${next}`
    const lost = (why) => log(`[sidecar] the sender was not told that ${what(d)} failed: ${why}`)
    sendToChat(d.senderId, notice).then(res => { if (!res?.ok) lost('the notice was not typed into its chat') }, err => lost(err.message))
  }

  // Read the recipient's transcript from where it stood when the post was
  // recorded. 'yes': the whole text is there as typed input. 'no': it is not.
  // 'unknown': the transcript could not be read, so nothing may be concluded.
  async function seen(d) {
    const t = transcriptFor(d.sessionId)
    if (!t?.path) return 'no'
    if (!t.adapter?.userInputTexts) return 'unknown'
    try {
      const size = fileSize(t.path)
      const prev = scanned.get(d.id)
      let from = prev?.path === t.path ? prev.offset : (d.tpath === t.path ? d.offset : 0)
      if (size < from) from = 0
      for await (const { line, offset } of readCompleteLines(t.path, from, size)) {
        from = offset
        if (!line.includes(d.groupId)) continue
        if (t.adapter.userInputTexts(line).some(text => containsSent(text, d.text))) return 'yes'
      }
      scanned.set(d.id, { path: t.path, offset: from })
      return 'no'
    } catch (err) {
      if (err.code === 'ENOENT') return 'no'
      logOnce(`read:${t.path}:${err.code || err.message}`, `[sidecar] could not read the transcript of ${d.sessionId.slice(0, 8)} to confirm ${what(d)}: ${err.message}`)
      return 'unknown'
    }
  }

  // A retry needs proof that the recipient is between turns, and a transcript that has stopped moving.
  function isQuiet(d) {
    const fpath = transcriptFor(d.sessionId)?.path
    try { if (fpath && now() - fs.statSync(fpath).mtimeMs < lim.quietMs) return false }
    catch (err) {
      if (err.code !== 'ENOENT') { logOnce(`stat:${fpath}:${err.code}`, `[sidecar] could not check the transcript of ${d.sessionId.slice(0, 8)}: ${err.message}`); return false }
    }
    return isIdle(d.sessionId) === true
  }

  // The recipient is gone: close the receipt. Returns true when it did.
  function closeIfGone(d) {
    const m = membership(d.groupId, d.sessionId)
    if (m === 'member') return false
    const why = m === 'left' ? 'the recipient left the group' : 'the group was closed'
    // A removed peer needs no instructions: forget its opening prompt. A lost post is reported.
    if (d.kind === 'opening') { log(`[sidecar] dropped ${what(d)} in group ${d.groupId}: ${why}`); drop([d.id]) } else fail(d.id, why)
    return true
  }

  const stillWanted = (id) => { const d = get(id); return d?.status === 'waiting' && !closeIfGone(d) }

  // The last check before a paste. sendToChat calls it under the chat's send
  // lock, so no other paste to this chat can run between this check and ours.
  async function mayPaste(id, needIdle) {
    const before = get(id)
    if (before?.status !== 'waiting') return false
    const state = await seen(before)
    // No await below this line: the group and the recipient cannot change before the paste.
    if (!stillWanted(id)) return false
    if (state === 'yes') { settle(id, 'delivered'); return false }
    if (needIdle && (state !== 'no' || !isQuiet(before))) return false
    patch(id, { attempts: get(id).attempts + 1, lastAttemptAt: now() }) // counted on disk before the paste
    return true
  }

  // Type the text into the recipient's chat. The first send right after a post
  // does not wait for an idle recipient: the harness queues it. A retry after a
  // paste does. A later try that follows no paste repeats the startup check instead.
  async function send(id, { needIdle = false, recheckReady = false } = {}) {
    if (sending.has(id)) return
    sending.add(id)
    try {
      const d = get(id)
      if (d?.status !== 'waiting' || closeIfGone(d)) return
      await sendToChat(d.sessionId, d.text, { resume: () => stillWanted(id), recheckReady, beforeSend: () => mayPaste(id, needIdle) })
    } catch (err) {
      logOnce(`send:${id}:${err.message}`, `[sidecar] could not send receipt ${id}: ${err.message}`)
    } finally {
      sending.delete(id)
    }
  }

  // A receipt from an earlier process counts only if its post made it into the
  // thread. A crash between the two writes leaves a receipt for a post nobody accepted.
  function verified(d) {
    if (!unverified.has(d.id)) return true
    if (!isCommitted(d)) {
      log(`[sidecar] dropped the receipt for ${what(d)} in group ${d.groupId}: its post was never accepted`)
      drop([d.id])
      unverified.delete(d.id)
      return false
    }
    unverified.delete(d.id)
    return true
  }

  async function check(d) {
    if (sending.has(d.id) || checking.has(d.id)) return
    checking.add(d.id)
    try {
      if (!verified(d)) return
      const state = await seen(d)
      const cur = get(d.id)
      if (cur?.status !== 'waiting') return
      if (state === 'yes') return settle(d.id, 'delivered')
      if (closeIfGone(cur)) return
      const t = now()
      if (t - cur.createdAt >= lim.giveUpMs) return fail(d.id, 'no confirmation in time')
      if (state !== 'no' || t - cur.lastAttemptAt < lim.retryAfterMs) return
      // Nothing was ever pasted, so a paste cannot be a duplicate. It needs a chat that has started, not an idle one.
      const neverPasted = cur.attempts === 0
      if (!neverPasted && !isQuiet(cur)) return
      if (cur.attempts >= lim.maxAttempts) return fail(d.id, `no confirmation after ${cur.attempts} tries`)
      patch(d.id, { lastAttemptAt: t }) // space out tries that end before a paste, such as a chat that does not start
      await send(d.id, { needIdle: !neverPasted, recheckReady: neverPasted })
    } catch (err) {
      logOnce(`check:${d.id}:${err.message}`, `[sidecar] delivery check failed for ${what(d)}: ${err.message}`)
    } finally {
      checking.delete(d.id)
    }
  }

  // Check every open receipt against its transcript and retry where it is safe.
  async function tick() {
    await Promise.all(Object.values(state.read()).filter(d => d.status === 'waiting').map(check))
  }

  function prune() {
    const cutoff = now() - lim.keepMs
    state.update(all => {
      const kept = Object.entries(all).filter(([, d]) => d.status === 'waiting' || (d.doneAt || 0) >= cutoff)
      return kept.length === Object.keys(all).length ? all : Object.fromEntries(kept)
    })
  }

  // Start the checks. The first one runs now, from the saved receipts and the
  // transcripts on disk, so it picks up where the last process stopped.
  function start() {
    if (timer) return
    const run = () => tick().catch(err => logOnce(`tick:${err.message}`, `[sidecar] delivery checks cannot run: ${err.message}`))
    try {
      prune()
      for (const d of Object.values(state.read())) if (d.status === 'waiting') unverified.add(d.id)
    } catch (err) { logOnce(`tick:${err.message}`, `[sidecar] delivery checks cannot run: ${err.message}`) }
    void run()
    timer = setInterval(run, lim.tickMs)
    timer.unref?.()
  }

  function stop() {
    clearInterval(timer)
    timer = null
  }

  // Status for one group: per-post recipient states, and the opening prompts.
  function statusFor(groupId) {
    const posts = new Map()
    const openings = []
    let all = {}
    try { all = state.read() }
    catch (err) { logOnce(`status:${err.message}`, `[sidecar] delivery status is unavailable: ${err.message}`) }
    for (const d of Object.values(all)) {
      if (d.groupId !== groupId) continue
      const row = { to: d.to, status: d.status }
      if (d.kind === 'opening') openings.push(row)
      else posts.set(d.seq, [...(posts.get(d.seq) || []), row])
    }
    return { posts, openings }
  }

  return { track, drop, send, fail, tick, start, stop, statusFor }
}
