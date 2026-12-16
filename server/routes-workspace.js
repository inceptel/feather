// Route group for Wiki, Memory, Scheduler, Sidecar, Inbox, Costs, Quick Links, Pins, and Bug Reports.
import { createBugService } from './core/bugs.js'
import { activeTmuxSessions } from './tmux.js'

export function installWorkspaceRoutes(app, {
  wrap,
  config,
  inbox,
  inboxActions,
  autoSwipe,
  inboxVoice,
  inboxVoiceProviders,
  inboxCopilot,
  sidecar,
  wiki,
  memory,
  scheduler,
  autopilot,
  chats,
  chatsState,
  usage,
  quickLinksState,
  pinsState,
  prefs,
  brief,
  intake,
}) {
  // Unified Inbox
  app.get('/api/inbox', wrap(req => {
    const rawCards = inbox.list({ includeArchived: req.query.archived === '1' })
    const liveTmux = activeTmuxSessions()
    const cards = rawCards.map(c => {
      if (c.archived || !c.sessionId) return c
      const createdMs = liveTmux.get(String(c.sessionId).slice(0, 8))
      if (!createdMs) return c
      try {
        const snap = chats.getMessages(c.sessionId, 8, 0)
        if (!snap?.working) return c
        return {
          ...c,
          liveActivity: {
            working: true,
            status: snap.activeToolIntent || 'Processing…',
            since: snap.workingSince || createdMs,
          },
        }
      } catch {
        return c
      }
    })
    const counts = inbox.counts()
    return { cards, unread: counts.unread, actionCount: counts.action, counts }
  }))
  app.post('/api/inbox/digest', wrap(req => inbox.addDigest(req.body || {})))
  app.post('/api/inbox/bulk', wrap(req => inbox.bulkMark(req.body || {})))
  app.post('/api/inbox/huh-all', wrap(req => inboxActions.huhAll(req.body || {})))
  app.post('/api/inbox/route', wrap(req => inboxActions.routeMessage(req.body || {})))
  app.post('/api/inbox/reroute', wrap(req => inboxActions.rerouteOmpTurn(req.body || {})))
  app.get('/api/inbox/tabs', wrap(req => inboxVoice.getAutoTabs({ force: req.query.refresh === '1' })))
  app.get('/api/inbox/voice/providers', wrap(() => inboxVoiceProviders.listProviders()))
  app.post('/api/inbox/voice/session', wrap(req => inboxVoiceProviders.startLiveSession(req.body || {})))
  app.post('/api/inbox/voice-command', wrap(req => inboxVoice.executeVoiceCommand(req.body || {})))
  app.post('/api/inbox/voice-buffer/clear', wrap(req => inboxVoice.clearChunkBuffer(req.body?.sessionId)))
  app.get('/api/inbox/copilot/status', wrap(() => inboxCopilot.status()))
  app.post('/api/inbox/copilot/run', wrap(req => inboxCopilot.triggerRun(req.body || {})))
  app.post('/api/inbox/suggestions', wrap(req => inboxCopilot.saveSuggestions(req.body?.suggestions || req.body)))
  app.get('/api/inbox/copilot/feedback', wrap(req => ({ feedback: inboxCopilot.readRecentFeedback(Number(req.query.limit) || 30) })))
  app.post('/api/inbox/copilot/feedback', wrap(req => inboxCopilot.recordFeedback(req.body || {})))
  app.get('/api/inbox/autoswipe', wrap(() => ({ rules: autoSwipe.listRules() })))
  app.post('/api/inbox/autoswipe', wrap(req => autoSwipe.addRule(req.body || {})))
  app.delete('/api/inbox/autoswipe/:id', wrap(req => autoSwipe.deleteRule(req.params.id)))
  app.post('/api/inbox/session/:id/clear', wrap(req => inbox.clearForSession(req.params.id)))
  app.post('/api/inbox/:id/list', wrap(req => autoSwipe.moveCardToList(req.params.id, req.body?.bucket)))
  app.post('/api/inbox/:id/reply', wrap(req => inbox.reply(req.params.id, req.body?.text, { keepOpen: Boolean(req.body?.keepOpen) })))
  app.post('/api/inbox/:id/mark', wrap(req => inbox.mark(req.params.id, req.body || {})))

  // One-tap screenshot bug filing -> separate bug chat + Inbox card
  const bugs = createBugService({ config, chats, inbox })
  app.post('/api/bugs', wrap(req => bugs.fileBug(req.body || {})))

  // Sidecars
  app.get('/api/sidecar', wrap(() => ({ groups: sidecar.listGroups() })))
  app.get('/api/sidecar/:id', wrap(req => ({ group: sidecar.getGroup(req.params.id), thread: sidecar.readThread(req.params.id) })))
  app.get('/api/sidecar/:id/stream', (req, res) => sidecar.handleStream(req, res))
  app.post('/api/sidecar', wrap(req => sidecar.createGroup(req.body || {})))
  app.post('/api/sidecar/post', wrap(req => sidecar.postMessage(req.body || {})))
  app.post('/api/sidecar/:id/post', wrap(req => sidecar.postMessage({ ...(req.body || {}), groupId: req.params.id })))
  app.post('/api/sidecar/:id/peers', wrap(req => sidecar.addPeer(req.params.id, req.body || {})))
  app.post('/api/sidecar/:id/peers/:role/delete', wrap(req => sidecar.removePeer(req.params.id, req.params.role)))
  app.post('/api/sidecar/:id/delete', wrap(req => sidecar.deleteGroup(req.params.id)))

  // Wiki & Memory
  app.get('/api/wiki', wrap(() => ({ pages: wiki.listPages() })))
  app.get('/api/wiki/page', wrap(req => wiki.readPage(req.query.page)))
  app.post('/api/wiki/page', wrap(req => wiki.writePage(req.body?.page, req.body?.content)))
  app.delete('/api/wiki/page', wrap(req => wiki.deletePage(req.query.page || req.body?.page)))
  app.get('/api/wiki/search', wrap(async req => ({ results: await wiki.search(String(req.query.q || '')) })))
  app.get('/api/wiki/history', wrap(async req => ({ commits: await wiki.history(req.query.page ? String(req.query.page) : null) })))
  app.get('/api/memory', wrap(() => memory.status()))
  app.post('/api/memory/consolidate', wrap(req => memory.consolidate({ force: Boolean(req.body?.force) })))

  // Scheduler & Autopilot controls
  app.get('/api/scheduler', wrap(() => ({ rules: scheduler.listRules(), runs: scheduler.recentRuns(40) })))
  app.post('/api/scheduler/rules', wrap(req => scheduler.upsertRule(req.body || {})))
  app.post('/api/scheduler/rules/:id/run', wrap(req => scheduler.runNow(decodeURIComponent(req.params.id))))
  app.post('/api/scheduler/rules/:id/toggle', wrap(req => { scheduler.setEnabled(decodeURIComponent(req.params.id), Boolean(req.body?.enabled)); return { ok: true } }))
  app.post('/api/scheduler/stop-all', wrap(() => {
    for (const [id, entry] of Object.entries(chatsState.read())) {
      if (entry?.autopilot?.enabled) autopilot.stop(id, { status: 'stopped', reason: 'Stopped all' })
    }
    return scheduler.stopAll()
  }))
  app.post('/api/scheduler/chats/:id/stop', wrap(req => { autopilot.stop(req.params.id); chats.interruptChat(req.params.id); return { ok: true } }))
  app.delete('/api/scheduler/rules/:id', wrap(req => { scheduler.deleteRule(decodeURIComponent(req.params.id)); return { ok: true } }))

  // Costs, Quick Links, Pins
  app.get('/api/usage', wrap(req => usage.snapshot(req.query.refresh === '1')))
  app.get('/api/quick-links', (_req, res) => res.json(quickLinksState.read()))
  app.post('/api/quick-links', wrap(req => {
    if (!Array.isArray(req.body)) throw Object.assign(new Error('expected array'), { status: 400 })
    quickLinksState.write(req.body)
    return { ok: true }
  }))
  app.get('/api/chat-pins', (_req, res) => res.json(pinsState.read()))
  app.post('/api/chat-pins/:id', wrap(req => {
    const id = String(req.params.id || '')
    if (!id || id.length > 120 || /[\/\\]|\.\.|\0/.test(id)) throw Object.assign(new Error('invalid chat id'), { status: 400 })
    if (typeof req.body?.pinned !== 'boolean') throw Object.assign(new Error('pinned must be a boolean'), { status: 400 })
    pinsState.update(all => {
      const next = { ...all }
      if (req.body.pinned === false) delete next[id]
      else next[id] = { pinned: true, openPage: Boolean(req.body?.openPage), at: Date.now() }
      return next
    })
    return pinsState.read()
  }))

  // Personal OS: PREFS.md, Brief (Read/Buy/Watch + Scratchpad), and Intake auto-router
  app.get('/api/prefs', wrap(() => ({ path: prefs.filePath, content: prefs.readRaw() })))
  app.post('/api/prefs', wrap(req => {
    const saved = prefs.write(req.body?.content)
    void wiki.commitIfDirty().catch(() => {})
    return saved
  }))

  app.get('/api/brief', wrap(req => ({
    items: brief.list({ bucket: String(req.query.bucket || 'all'), status: String(req.query.status || 'open') }),
    counts: brief.counts(),
  })))
  app.post('/api/brief', wrap(req => ({ item: brief.add(req.body || {}), counts: brief.counts() })))
  app.get('/api/brief/scratchpad', wrap(() => brief.readScratchpad()))
  app.post('/api/brief/scratchpad', wrap(req => {
    const saved = brief.writeScratchpad(req.body?.content)
    void wiki.commitIfDirty().catch(() => {})
    return saved
  }))
  app.patch('/api/brief/:id', wrap(req => ({ item: brief.update(req.params.id, req.body || {}), counts: brief.counts() })))
  app.post('/api/brief/:id', wrap(req => ({ item: brief.update(req.params.id, req.body || {}), counts: brief.counts() })))
  app.delete('/api/brief/:id', wrap(req => ({ ...brief.remove(req.params.id), counts: brief.counts() })))
  app.post('/api/brief/:id/discuss', wrap(req => brief.discuss(req.params.id, req.body?.prompt || '')))

  app.get('/api/intake/config', wrap(() => ({
    token: intake.ensureToken(),
    publicUrl: config?.publicOrigin ? `${config.publicOrigin}/public/v3-intake` : '',
    localUrl: `http://127.0.0.1:${config?.port || 4875}/api/intake`,
  })))
  app.post('/api/intake/rotate', wrap(() => ({ token: intake.rotateToken() })))
  app.post('/api/intake', wrap(req => intake.capture(req.body || {})))
  app.post('/api/public/intake', wrap(req => {
    const provided = req.get('X-Feather-Intake-Token') || req.get('Authorization') || ''
    if (!intake.validateToken(provided)) throw Object.assign(new Error('invalid intake token'), { status: 401 })
    return intake.capture(req.body || {})
  }))
}
