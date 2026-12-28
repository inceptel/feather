import path from 'node:path'
import { createInboxService } from './inbox.js'
import { createInboxActions } from './inbox-actions.js'
import { createInboxVoiceService } from './inbox-voice.js'
import { createInboxVoiceProviders } from './inbox-voice-providers.js'
import { createInboxCopilotService } from './inbox-copilot.js'
import { createPhoneAlerts } from './phone-alerts.js'

export function createInboxStack({ config, llm, chats, chatsState, streamHub, env, webPush }) {
  const inbox = createInboxService({
    file: config.files.inbox,
    llm,
    chatsState,
    sendToChat: (id, text) => chats.sendToChat(id, text),
    createChat: (opts) => chats.createChat(opts),
    onUpdate: (ev) => streamHub.broadcastGlobal('inbox_updated', ev),
  })
  const inboxActions = createInboxActions({
    inbox, chats, chatsState, llm, ompSessionsDir: config.harness.ompSessionsDir,
  })
  const inboxVoiceProviders = createInboxVoiceProviders({ home: config.home, env })
  const inboxVoice = createInboxVoiceService({ inbox, inboxActions, llm, providers: inboxVoiceProviders })
  const inboxCopilot = createInboxCopilotService({
    inbox,
    stateDir: config.stateDir,
    scriptPath: path.join(config.appDir, 'bin/feather-inbox-copilot.mjs'),
    port: config.port,
  })

  const phoneAlerts = createPhoneAlerts({ config, inbox, chats, chatsState, webPush })
  return { inbox, inboxActions, inboxVoice, inboxVoiceProviders, inboxCopilot, phoneAlerts }
}
