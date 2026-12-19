export type NetworkPhase = 'online' | 'offline' | 'reconnecting' | 'recovered'

export interface NetworkStatusOptions {
  /** Lightweight reachability probe; resolves true when server answers, false otherwise. */
  probe: (signal: AbortSignal) => Promise<boolean>
  /** Called immediately when network/app wakes up and streams should reconnect without waiting for backoff. */
  onReconnectNeeded?: () => void
  /** Called once connectivity is verified healthy after being offline or reconnecting. */
  onRecovered?: () => void
  /** Called whenever the displayed phase changes. */
  onPhaseChange?: (phase: NetworkPhase) => void
  /** Injectable environment for unit testing. */
  isOnline?: () => boolean
  probeTimeoutMs?: number
  recoveredDurationMs?: number
  hiddenThresholdMs?: number
  backoffMs?: number[]
}

const DEFAULT_BACKOFF = [300, 800, 1500, 3000, 5000]

export function createNetworkMonitor(opts: NetworkStatusOptions) {
  const isOnline = opts.isOnline || (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  const probeTimeoutMs = opts.probeTimeoutMs ?? 3_000
  const recoveredDurationMs = opts.recoveredDurationMs ?? 1_800
  const hiddenThresholdMs = opts.hiddenThresholdMs ?? 4_000
  const backoff = opts.backoffMs?.length ? opts.backoffMs : DEFAULT_BACKOFF

  let phase: NetworkPhase = isOnline() ? 'online' : 'offline'
  let closed = false
  let attempt = 0
  let hiddenAt = 0
  let probing = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let recoveredTimer: ReturnType<typeof setTimeout> | null = null
  let activeProbeAbort: AbortController | null = null

  function setPhase(next: NetworkPhase) {
    if (phase === next) return
    phase = next
    opts.onPhaseChange?.(next)
  }

  function clearRetry() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
  }

  function clearRecovered() {
    if (recoveredTimer) { clearTimeout(recoveredTimer); recoveredTimer = null }
  }

  function abortProbe() {
    if (activeProbeAbort) { activeProbeAbort.abort(); activeProbeAbort = null }
    probing = false
  }

  function scheduleProbe() {
    if (closed || retryTimer || !isOnline()) return
    const delay = backoff[Math.min(attempt, backoff.length - 1)]
    attempt++
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!closed) void runProbe(true)
    }, delay)
  }

  function markHealthy(announceRecovered: boolean) {
    clearRetry()
    clearRecovered()
    attempt = 0
    if (announceRecovered) {
      setPhase('recovered')
      opts.onRecovered?.()
      recoveredTimer = setTimeout(() => {
        recoveredTimer = null
        if (!closed && phase === 'recovered') setPhase('online')
      }, recoveredDurationMs)
    } else {
      setPhase('online')
    }
  }

  async function runProbe(triggerReconnect: boolean): Promise<boolean> {
    if (closed) return false
    if (!isOnline()) {
      clearRetry()
      clearRecovered()
      abortProbe()
      setPhase('offline')
      return false
    }
    if (probing) return false
    clearRetry()
    probing = true
    const ac = new AbortController()
    activeProbeAbort = ac
    const timeout = setTimeout(() => ac.abort(), probeTimeoutMs)
    let ok = false
    try {
      ok = await opts.probe(ac.signal)
    } catch {
      ok = false
    } finally {
      clearTimeout(timeout)
      if (activeProbeAbort === ac) { activeProbeAbort = null; probing = false }
    }
    if (closed) return false
    if (ok) {
      const wasDown = phase === 'offline' || phase === 'reconnecting'
      if (triggerReconnect) opts.onReconnectNeeded?.()
      markHealthy(wasDown)
      return true
    }
    if (!isOnline()) {
      setPhase('offline')
    } else {
      setPhase('reconnecting')
      scheduleProbe()
    }
    return false
  }

  function handleOffline() {
    if (closed) return
    clearRetry()
    clearRecovered()
    abortProbe()
    attempt = 0
    setPhase('offline')
  }

  function handleOnline() {
    if (closed) return
    clearRetry()
    clearRecovered()
    abortProbe()
    attempt = 0
    setPhase('reconnecting')
    opts.onReconnectNeeded?.()
    void runProbe(false)
  }

  function handleVisibilityChange(hidden: boolean) {
    if (closed) return
    if (hidden) {
      hiddenAt = Date.now()
      return
    }
    const elapsed = hiddenAt ? Date.now() - hiddenAt : 0
    hiddenAt = 0
    if (!isOnline()) {
      handleOffline()
      return
    }
    if (phase === 'offline' || phase === 'reconnecting') {
      handleOnline()
    } else if (elapsed >= hiddenThresholdMs) {
      // iOS Safari / PWA frequently suspends TCP sockets while backgrounded without firing offline/onerror.
      void runProbe(true)
    }
  }

  function reportStreamDisconnected() {
    if (closed) return
    if (!isOnline()) {
      handleOffline()
      return
    }
    if (phase !== 'reconnecting') {
      clearRecovered()
      setPhase('reconnecting')
    }
    if (!probing && !retryTimer) void runProbe(false)
  }

  function reportStreamConnected() {
    if (closed) return
    if (phase === 'offline' || phase === 'reconnecting') {
      markHealthy(true)
    }
  }

  function retryNow() {
    if (closed) return
    clearRetry()
    clearRecovered()
    abortProbe()
    attempt = 0
    if (!isOnline()) {
      setPhase('offline')
      // Still try one real probe in case navigator.onLine is stale (common on captive portals / iOS).
      setPhase('reconnecting')
    } else {
      setPhase('reconnecting')
    }
    opts.onReconnectNeeded?.()
    void runProbe(false)
  }

  function dispose() {
    closed = true
    clearRetry()
    clearRecovered()
    abortProbe()
  }

  return {
    getPhase: () => phase,
    handleOffline,
    handleOnline,
    handleVisibilityChange,
    reportStreamDisconnected,
    reportStreamConnected,
    retryNow,
    dispose,
  }
}

export function attachBrowserNetworkListeners(monitor: ReturnType<typeof createNetworkMonitor>): () => void {
  const onOff = () => monitor.handleOffline()
  const onOn = () => monitor.handleOnline()
  const onVis = () => monitor.handleVisibilityChange(document.hidden)
  const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) monitor.handleVisibilityChange(false) }
  const conn = (navigator as any)?.connection
  const onConnChange = () => {
    if (navigator.onLine === false) monitor.handleOffline()
    else monitor.handleOnline()
  }
  window.addEventListener('offline', onOff)
  window.addEventListener('online', onOn)
  document.addEventListener('visibilitychange', onVis)
  window.addEventListener('pageshow', onPageShow)
  conn?.addEventListener?.('change', onConnChange)
  return () => {
    window.removeEventListener('offline', onOff)
    window.removeEventListener('online', onOn)
    document.removeEventListener('visibilitychange', onVis)
    window.removeEventListener('pageshow', onPageShow)
    conn?.removeEventListener?.('change', onConnChange)
    monitor.dispose()
  }
}
