import { createInboxService } from './inbox.js'
import { createPhoneAlerts } from './phone-alerts.js'

export function createInboxStack({ config, llm, chats, chatsState, streamHub, webPush }) {
  const inbox = createInboxService({
    file: config.files.inbox,
    llm,
    chatsState,
    onUpdate: (ev) => streamHub.broadcastGlobal('inbox_updated', ev),
  })
  const phoneAlerts = createPhoneAlerts({ config, inbox, chats, chatsState, webPush })
  return { inbox, phoneAlerts }
}
