import { createPrefsService } from './prefs.js'
import { createBriefService } from './brief.js'

export function createPersonalServices({ config, streamHub, getChats }) {
  const prefs = createPrefsService({ wikiDir: config.wikiDir })
  const brief = createBriefService({
    file: config.files.brief,
    wikiDir: config.wikiDir,
    createChat: (opts) => getChats().createChat(opts),
    onUpdate: (ev) => streamHub.broadcastGlobal('brief_updated', ev),
  })
  return { prefs, brief }
}
