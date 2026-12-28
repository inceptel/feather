import path from 'node:path'
import { createSidecarService } from './sidecar.js'
import { createSidecarDelivery } from './sidecar-delivery.js'

// Build the sidecar service and its delivery receipts on top of the chat service.
// Every sidecar paste goes through chats.sendToChat, the one tmux send path.
export function createSidecarStack({ config, chats, isTmuxActive, now = Date.now }) {
  let sidecar
  const deliveries = createSidecarDelivery({
    file: path.join(config.sidecarsDir, 'deliveries.json'),
    sendToChat: (id, text, opts) => chats.sendToChat(id, text, { ...opts, automatic: true }),
    transcriptFor: (id) => ({ path: chats.resolveTranscriptPath(id), adapter: chats.resolveAdapter(id) }),
    // Proof that a chat is between turns: its process is gone, or its transcript ends on a finished turn.
    isIdle: (id) => !isTmuxActive(id) || chats.getMessages(id, 1).turnEnded === true,
    membership: (groupId, sessionId) => sidecar.membership(groupId, sessionId),
    now,
    isCommitted: (d) => d.kind === 'opening' ? sidecar.membership(d.groupId, d.sessionId) === 'member' : sidecar.hasPost(d.groupId, d.seq),
  })
  sidecar = createSidecarService({
    dir: config.sidecarsDir,
    defaultAgent: config.defaultAgent,
    deliveries,
    spawnPeer: (opts) => chats.createChat(opts),
    killPeer: (id) => chats.deleteChat(id),
    isDriverAlive: (id) => isTmuxActive(id),
  })
  // A read-only instance shares its state with the live one. It must not check or retry anything.
  const start = () => { if (!config.readOnly) deliveries.start() }
  return { sidecar, deliveries: { ...deliveries, start } }
}
