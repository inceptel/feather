import test from 'node:test'
import assert from 'node:assert/strict'
import { createNetworkMonitor, type NetworkPhase } from '../frontend/src/lib/networkStatus.ts'

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

test('networkMonitor transitions offline -> reconnecting -> recovered -> online immediately on WiFi drop & return', async () => {
  let online = true
  let probeOk = true
  let reconnects = 0
  let recoveries = 0
  const phases: NetworkPhase[] = []

  const mon = createNetworkMonitor({
    isOnline: () => online,
    probe: async () => probeOk,
    onPhaseChange: p => phases.push(p),
    onReconnectNeeded: () => { reconnects++ },
    onRecovered: () => { recoveries++ },
    recoveredDurationMs: 40,
    backoffMs: [20, 40],
  })

  assert.equal(mon.getPhase(), 'online')

  // Drop WiFi -> immediate 0ms offline transition
  online = false
  mon.handleOffline()
  assert.equal(mon.getPhase(), 'offline')

  // WiFi returns -> immediately switches to reconnecting, calls onReconnectNeeded, probes health, then recovered -> online
  online = true
  probeOk = true
  mon.handleOnline()
  assert.equal(mon.getPhase(), 'reconnecting')
  assert.equal(reconnects, 1)

  await wait(15)
  assert.equal(mon.getPhase(), 'recovered')
  assert.equal(recoveries, 1)

  await wait(55)
  assert.equal(mon.getPhase(), 'online')
  assert.deepEqual(phases, ['offline', 'reconnecting', 'recovered', 'online'])

  mon.dispose()
})

test('networkMonitor retries quickly on transient server blip and supports instant manual retryNow', async () => {
  let probeCalls = 0
  let probeOk = false
  let reconnects = 0

  const mon = createNetworkMonitor({
    isOnline: () => true,
    probe: async () => { probeCalls++; return probeOk },
    onReconnectNeeded: () => { reconnects++ },
    recoveredDurationMs: 30,
    backoffMs: [25, 40],
  })

  mon.reportStreamDisconnected()
  assert.equal(mon.getPhase(), 'reconnecting')
  await wait(15)
  assert.equal(probeCalls, 1)
  assert.equal(mon.getPhase(), 'reconnecting')

  // Server comes back -> manual retryNow cancels backoff and recovers immediately
  probeOk = true
  mon.retryNow()
  await wait(15)
  assert.equal(mon.getPhase(), 'recovered')
  assert.ok(reconnects >= 1)

  await wait(45)
  assert.equal(mon.getPhase(), 'online')
  mon.dispose()
})

test('networkMonitor probes on iOS foreground resume after being hidden', async () => {
  let probeCalls = 0
  let reconnects = 0
  const mon = createNetworkMonitor({
    isOnline: () => true,
    probe: async () => { probeCalls++; return true },
    onReconnectNeeded: () => { reconnects++ },
    hiddenThresholdMs: 10,
  })

  mon.handleVisibilityChange(true)
  await wait(25)
  mon.handleVisibilityChange(false)
  await wait(15)

  assert.equal(probeCalls, 1)
  assert.equal(reconnects, 1)
  assert.equal(mon.getPhase(), 'online')
  mon.dispose()
})
