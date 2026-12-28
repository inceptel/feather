import { createHash } from 'node:crypto'
import { createKeyedLock } from '../sendlock.js'
import { isRecord } from '../state.js'
import { httpError } from '../config.js'
import { tmuxName } from '../tmux.js'

const RECEIPT_TTL_MS = 14 * 24 * 60 * 60 * 1000
const MAX_RECEIPTS_PER_CHAT = 200

// The one path that types a message into a chat's tmux pane.
// Sends to one chat run one at a time, in order, under a per-chat lock.
export function createChatSender({
  config, chatsState, receiptsState, readyPromises, trackReadiness,
  resolveAdapter, resumeChatProcess, watchWhenReady,
  tmuxIsActiveImpl, deliverToTmuxImpl, waitForPaneSettledImpl,
}) {
  const sendLock = createKeyedLock()

  // False when the agent's own startup check, or a settled screen, says it has not finished starting.
  async function hasStarted(id) {
    const adapter = resolveAdapter(id)
    const ok = adapter?.waitUntilReady
      ? await adapter.waitUntilReady({ id, entry: chatsState.read()[id], config })
      : await waitForPaneSettledImpl(tmuxName(id))
    return ok !== false
  }

  // recheckReady repeats the startup check on a chat that is already running:
  // for a first paste after an earlier send found the chat not ready.
  // beforeSend runs under the lock, right before the paste. If it resolves to
  // false, nothing is pasted. A caller uses it to make a last check without
  // taking the lock a second time.
  async function sendToChat(id, text, { messageId = null, maySend = null, resume = true, scheduled = false, automatic = false, recheckReady = false, beforeSend = null } = {}) {
    const clean = String(text ?? '')
    if (!clean.trim()) throw httpError(400, 'message text is required')
    return sendLock(id, async () => {
      const hash = createHash('sha256').update(clean).digest('hex')
      if (messageId) {
        const prev = receiptsState.read()[id]?.[messageId]
        if (prev) {
          if (prev.hash !== hash) throw httpError(409, 'message id already used with different text')
          return prev.response
        }
      }
      if (messageId?.startsWith('quick-') && chatsState.read()[id]?.archived) {
        throw httpError(409, 'This chat was archived. Choose another chat.')
      }
      if (maySend && !maySend()) return { ok: false, cancelled: true }
      const needsResume = !tmuxIsActiveImpl(id)
      if (needsResume) {
        if (!(typeof resume === 'function' ? resume() : resume)) return { ok: false, cancelled: true, dormant: true }
        readyPromises.delete(id)
        resumeChatProcess(id)
      }
      // A deferred first start and a resumed OMP chat can both install a
      // readiness gate. Reuse it instead of checking the same pane twice.
      if (readyPromises.has(id)) {
        const readyOk = await (readyPromises.get(id) ?? trackReadiness(id, chatsState.read()[id], resolveAdapter(id)))
        if (!readyOk || !tmuxIsActiveImpl(id)) {
          throw httpError(503, 'Chat agent did not finish starting — please retry')
        }
        if (maySend && !maySend()) return { ok: false, cancelled: true }
      } else if ((needsResume || recheckReady) && !(await hasStarted(id))) {
        throw httpError(503, 'Chat agent did not finish starting — please retry')
      }
      const adapter = resolveAdapter(id)
      if (adapter?.ensureInputReady && !(await adapter.ensureInputReady(id))) throw httpError(503, 'Chat agent is waiting on a startup prompt — please retry')
      if (maySend && !maySend()) return { ok: false, cancelled: true }
      const options = scheduled && adapter?.prepareScheduled
        ? await adapter.prepareScheduled(id, { maySend })
        : !maySend && adapter?.prepareMessage ? await adapter.prepareMessage(id, clean, messageId) : undefined
      if (options?.cancelled) return { ok: false, cancelled: true }
      if (beforeSend && !(await beforeSend())) return { ok: false, cancelled: true }
      watchWhenReady(id, { fromEnd: true })
      const res = await deliverToTmuxImpl(id, clean, { ...options, maySend })
      if (res.cancelled) return { ok: false, cancelled: true }
      if (scheduled && adapter?.prepareScheduled && !res.observed) {
        throw httpError(503, 'Codex did not acknowledge the scheduled input. Check the chat before retrying.')
      }
      const response = { ok: true, submitted: true, sentAt: new Date().toISOString(), observed: res.observed }
      if (messageId) {
        receiptsState.update(all => {
          const perChat = isRecord(all[id]) ? { ...all[id] } : {}
          perChat[messageId] = { hash, response, at: Date.now() }
          return { ...all, [id]: perChat }
        })
      }
      // A schedule can write into an otherwise ordinary conversation.
      // Remember the source so a later manual message restores eligibility.
      chatsState.update(meta => meta[id] ? {
        ...meta, [id]: { ...meta[id], updatedAt: response.sentAt, lastInputAutomated: scheduled || automatic || undefined },
      } : meta)
      return response
    })
  }

  function pruneReceipts() {
    const cutoff = Date.now() - RECEIPT_TTL_MS
    let pruned = 0
    receiptsState.update(all => {
      const next = {}
      for (const [sid, map] of Object.entries(all || {})) {
        if (!isRecord(map)) continue
        const kept = Object.entries(map)
          .filter(([, rec]) => (rec?.at || Date.parse(rec?.response?.sentAt || '') || 0) >= cutoff)
          .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
          .slice(0, MAX_RECEIPTS_PER_CHAT)
        pruned += Object.keys(map).length - kept.length
        if (kept.length) next[sid] = Object.fromEntries(kept)
      }
      return next
    })
    return pruned
  }

  return { sendToChat, pruneReceipts, isSending: sendLock.busy }
}
