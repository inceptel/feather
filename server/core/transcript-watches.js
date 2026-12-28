// CLI sessions can sit at an empty prompt for hours before their transcript
// exists. Arm discovery again on each send and when the service reconnects.
export function createTranscriptWatches({
  chatsState, config, resolveAdapter, resolveTranscriptPath, streamHub, isActive,
}) {
  const timers = new Map()
  function cancelWatch(id) {
    clearTimeout(timers.get(id))
    timers.delete(id)
  }

  function bindIfAvailable(id) {
    const meta = chatsState.read()
    const entry = meta[id]
    if (!entry?.ownedByV3 || entry.archived || entry.externalId || config.readOnly) return null
    const hit = resolveAdapter(id)?.recoverTranscript?.(id, meta, config)
    if (!hit) return null
    return bind(id, hit.externalId) ? hit.fpath : null
  }

  function bind(id, externalId) {
    let adopted = false
    chatsState.update(meta => {
      const current = meta[id]
      if (!current || current.archived || current.externalId) return meta
      if (Object.entries(meta).some(([other, e]) =>
        other !== id && (other === externalId || (e.agent === current.agent && e.externalId === externalId)))) return meta
      const { deferredStart, ...entry } = current
      adopted = true
      return { ...meta, [id]: { ...entry, externalId } }
    })
    if (adopted) streamHub.broadcastGlobal('sessions_changed', { id })
    return adopted
  }

  // Other harnesses report their binding asynchronously after launch.
  function onAdopted(id, externalId, fpath) {
    if (!bind(id, externalId)) return
    cancelWatch(id)
    streamHub.resetOffset(id, 0)
    streamHub.watchTranscript(fpath, id, { fromEnd: false })
    streamHub.processFile(fpath, id)
  }

  function watchWhenReady(id, { fromEnd = false } = {}) {
    cancelWatch(id)
    const locate = () => bindIfAvailable(id) || resolveTranscriptPath(id)
    const path = locate()
    if (path) {
      // Existing history is for the reader. Replaying old completions here
      // could close today's job, trigger autopilot or send duplicate alerts.
      streamHub.watchTranscript(path, id, { fromEnd })
      return true
    }
    const delayed = Boolean(resolveAdapter(id)?.recoverTranscript)
    let attempts = 0
    function poll() {
      timers.delete(id)
      try {
        const found = locate()
        if (found) {
          streamHub.watchTranscript(found, id, { fromEnd: false })
          streamHub.processFile(found, id)
          return
        }
        attempts++
        if (attempts < (delayed ? 300 : 30) && isActive(id)) arm()
      } catch (error) {
        console.warn('[transcript] discovery failed for', id.slice(0, 8), error.message)
      }
    }
    function arm() {
      const t = setTimeout(poll, delayed && attempts < 20 ? 500 : 2000)
      t.unref()
      timers.set(id, t)
    }
    arm()
    return false
  }

  function closeWatches() {
    for (const id of timers.keys()) cancelWatch(id)
  }
  return { watchWhenReady, cancelWatch, bindIfAvailable, onAdopted, closeWatches }
}
