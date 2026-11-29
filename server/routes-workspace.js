// Route group for Wiki, Memory, Scheduler, Sidecar, Inbox, Costs, Quick Links, and Pins.
export function installWorkspaceRoutes(app, {
  wrap,
  inbox,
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
}) {
  // Unified Inbox
  app.get('/api/inbox', wrap(req => ({ cards: inbox.list({ includeArchived: req.query.archived === '1' }), unread: inbox.unreadCount() })))
  app.post('/api/inbox/digest', wrap(req => inbox.addDigest(req.body || {})))
  app.post('/api/inbox/:id/reply', wrap(req => inbox.reply(req.params.id, req.body?.text)))
  app.post('/api/inbox/:id/mark', wrap(req => inbox.mark(req.params.id, req.body || {})))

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
}
