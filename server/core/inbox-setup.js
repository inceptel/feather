import path from 'node:path'
import { createInboxService } from './inbox.js'
import { createInboxActions } from './inbox-actions.js'
import { createAutoSwipeService } from './inbox-autoswipe.js'
import { createInboxVoiceService } from './inbox-voice.js'
import { createInboxVoiceProviders } from './inbox-voice-providers.js'
import { createInboxCopilotService } from './inbox-copilot.js'
import { createPhoneAlerts } from './phone-alerts.js'

export function createInboxStack({ config, llm, chats, chatsState, brief, streamHub, env, webPush }) {
  let autoSwipe
  const inbox = createInboxService({
    file: config.files.inbox,
    llm,
    chatsState,
    sendToChat: (id, text) => chats.sendToChat(id, text),
    createChat: (opts) => chats.createChat(opts),
    onUpdate: (ev) => streamHub.broadcastGlobal('inbox_updated', ev),
    onIncomingCard: (card) => autoSwipe ? autoSwipe.applyOnIncoming(card) : card,
  })
  autoSwipe = createAutoSwipeService({
    file: path.join(config.stateDir, 'inbox-autoswipe.json'),
    brief,
    inbox,
  })
  const inboxActions = createInboxActions({
    inbox, chats, chatsState, llm, ompSessionsDir: config.harness.ompSessionsDir,
  })
  const inboxVoiceProviders = createInboxVoiceProviders({ home: config.home, env })
  const inboxVoice = createInboxVoiceService({ inbox, inboxActions, autoSwipe, llm, providers: inboxVoiceProviders })
  const inboxCopilot = createInboxCopilotService({
    inbox,
    stateDir: config.stateDir,
    scriptPath: path.join(config.appDir, 'bin/feather-inbox-copilot.mjs'),
    port: config.port,
  })

  const phoneAlerts = createPhoneAlerts({ config, inbox, chats, chatsState, webPush })
  return { inbox, inboxActions, autoSwipe, inboxVoice, inboxVoiceProviders, inboxCopilot, phoneAlerts }
}
