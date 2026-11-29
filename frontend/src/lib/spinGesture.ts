export interface SpinGestureConfig {
  calibrationMs: number
  windowMs: number
  minBaselineDps: number
  noiseMarginDps: number
  minExcessDps: number
  minPeakDps: number
  minIntegratedDegrees: number
  minActiveSamples: number
  maxSampleGapMs: number
}

export interface SpinSampleInput {
  timestamp?: number
  alpha?: number | null
  beta?: number | null
  gamma?: number | null
  accelerationMagnitude?: number
}

export interface SpinGestureResult {
  status: 'calibrating' | 'armed' | 'triggered'
  triggered: boolean
  baselineDps: number
  integratedDegrees: number
  peakDps: number
  activeSamples: number
}

const DEFAULTS: SpinGestureConfig = {
  calibrationMs: 800,
  windowMs: 1400,
  minBaselineDps: 90,
  noiseMarginDps: 95,
  minExcessDps: 180,
  minPeakDps: 520,
  minIntegratedDegrees: 720,
  minActiveSamples: 4,
  maxSampleGapMs: 120,
}

const finiteNumber = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const vectorNorm = (x: unknown, y: unknown, z: unknown) => Math.hypot(finiteNumber(x), finiteNumber(y), finiteNumber(z))

interface SamplePoint {
  timestamp: number
  speedDps: number
  degrees: number
  minExcessDps: number
}

function summarize(samples: SamplePoint[], baselineDps: number) {
  let integratedDegrees = 0
  let peakDps = 0
  let activeSamples = 0
  for (const s of samples) {
    integratedDegrees += s.degrees
    peakDps = Math.max(peakDps, s.speedDps)
    if (s.speedDps - baselineDps >= s.minExcessDps) activeSamples += 1
  }
  return { integratedDegrees, peakDps, activeSamples }
}

export function createSpinGestureDetector(options: Partial<SpinGestureConfig> = {}) {
  const config: SpinGestureConfig = { ...DEFAULTS, ...options }
  let startedAt: number | null = null
  let lastAt: number | null = null
  let calibrated = false
  let baselineDps = config.minBaselineDps
  let calibrationSpeeds: number[] = []
  let samples: SamplePoint[] = []
  let triggered = false

  function reset() {
    startedAt = null
    lastAt = null
    calibrated = false
    baselineDps = config.minBaselineDps
    calibrationSpeeds = []
    samples = []
    triggered = false
  }

  const currentStatus = (): 'calibrating' | 'armed' | 'triggered' =>
    triggered ? 'triggered' : calibrated ? 'armed' : 'calibrating'

  function result(extra: Partial<SpinGestureResult> = {}): SpinGestureResult {
    return { status: currentStatus(), triggered, baselineDps, ...summarize(samples, baselineDps), ...extra }
  }

  function finishCalibration() {
    const avg = calibrationSpeeds.length
      ? calibrationSpeeds.reduce((sum, s) => sum + s, 0) / calibrationSpeeds.length
      : 0
    baselineDps = Math.max(config.minBaselineDps, avg + config.noiseMarginDps)
    calibrated = true
    samples = []
  }

  function sample(reading: SpinSampleInput, opts: { commitTrigger?: boolean } = {}): SpinGestureResult {
    const commitTrigger = opts.commitTrigger !== false
    const now = typeof reading?.timestamp === 'number' && Number.isFinite(reading.timestamp) ? reading.timestamp : Date.now()
    const speedDps = vectorNorm(reading?.alpha, reading?.beta, reading?.gamma)

    if (startedAt === null) { startedAt = now; lastAt = now }
    if (triggered) return result()

    if (!calibrated) {
      calibrationSpeeds.push(speedDps)
      lastAt = now
      if (now - startedAt < config.calibrationMs) return result()
      finishCalibration()
      return result()
    }

    const gapMs = Math.max(0, Math.min(now - (lastAt ?? now), config.maxSampleGapMs))
    lastAt = now
    const excessDps = Math.max(0, speedDps - baselineDps)
    samples.push({ timestamp: now, speedDps, degrees: excessDps * (gapMs / 1000), minExcessDps: config.minExcessDps })

    const cutoff = now - config.windowMs
    samples = samples.filter(s => s.timestamp >= cutoff)

    const summary = summarize(samples, baselineDps)
    const wouldTrigger =
      summary.integratedDegrees >= config.minIntegratedDegrees &&
      summary.peakDps >= config.minPeakDps &&
      summary.activeSamples >= config.minActiveSamples
    if (wouldTrigger && commitTrigger) triggered = true

    return result({ ...summary, triggered: triggered || wouldTrigger })
  }

  return { reset, sample, getState: () => result() }
}

export function motionEventToSpinSample(event: DeviceMotionEvent, timestamp = Date.now()): SpinSampleInput {
  const r = event?.rotationRate || ({} as DeviceMotionEventRotationRate)
  const a = event?.accelerationIncludingGravity || event?.acceleration || ({} as DeviceMotionEventAcceleration)
  return {
    timestamp,
    alpha: r.alpha,
    beta: r.beta,
    gamma: r.gamma,
    accelerationMagnitude: vectorNorm(a.x, a.y, a.z),
  }
}
