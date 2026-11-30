import { createPrefsService } from './prefs.js'
import { createBriefService } from './brief.js'
import { createIntakeService } from './intake.js'

export function createPersonalServices({ config, llm, streamHub, getInbox, getChats }) {
  const prefs = createPrefsService({ wikiDir: config.wikiDir })
  const brief = createBriefService({
    file: config.files.brief,
    wikiDir: config.wikiDir,
    createChat: (opts) => getChats().createChat(opts),
    onUpdate: (ev) => streamHub.broadcastGlobal('brief_updated', ev),
  })
  const intake = createIntakeService({
    tokenFile: config.files.intakeToken,
    brief,
    inbox: { addDigest: (opts) => getInbox().addDigest(opts) },
    llm,
    createChat: (opts) => getChats().createChat(opts),
    readUserPrefs: () => prefs.readForPrompt(),
  })
  return { prefs, brief, intake }
}
