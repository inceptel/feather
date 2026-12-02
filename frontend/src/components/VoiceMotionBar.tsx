import { Show, createSignal, onCleanup } from 'solid-js'
import { motionController } from '../lib/motionPermission'

export type SpinUiState = 'off' | 'needs-permission' | 'calibrating' | 'armed' | 'denied' | 'unsupported'

export interface MotionChartPoint {
  peakDps: number
  degrees: number
}

export interface TossCalibrationStats {
  maxPeakDps: number
  maxDegrees: number
  hits: number
}

interface Props {
  active: boolean
  spinState: SpinUiState
  peakDps: number
  degrees: number
  series: MotionChartPoint[]
  calibrating: boolean
  calStats: TossCalibrationStats
  onToggleCal: () => void
}

function polyline(series: MotionChartPoint[], pick: (p: MotionChartPoint) => number, maxVal: number): string {
  if (!series.length) return ''
  const w = 180
  const h = 36
  return series.map((pt, i) => {
    const x = series.length === 1 ? w : (i / (series.length - 1)) * w
    const ratio = Math.min(1, Math.max(0, pick(pt) / maxVal))
    const y = h - 2 - ratio * (h - 4)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
}

export function MocapButton() {
  const [snap, setSnap] = createSignal(motionController.getSnapshot())
  const unsub = motionController.subscribe(setSnap)
  onCleanup(unsub)

  const stateClass = () => {
    const s = snap()
    if (s.armed) return 'mocap-on'
    if (s.permission === 'denied') return 'mocap-denied'
    if (s.permission === 'unknown') return 'mocap-prompt'
    return ''
  }

  const label = () => {
    const s = snap()
    if (s.permission === 'denied') return 'Mocap denied'
    if (s.permission === 'granted' && !s.enabled) return 'Mocap off'
    return 'Mocap'
  }

  const title = () => {
    const s = snap()
    if (s.armed) return 'Mocap armed (spin phone to send voice memo) — tap to turn off'
    if (s.permission === 'unknown') return 'Tap once to allow motion access for this session (spin-to-send)'
    if (s.permission === 'denied') return 'Motion permission denied — reload tab to allow'
    return 'Mocap paused — tap to re-enable (no permission prompt)'
  }

  return (
    <Show when={snap().supported}>
      <button
        type="button"
        class={`pill pill-mocap ${stateClass()}`}
        aria-pressed={snap().armed}
        title={title()}
        onClick={() => void motionController.toggleMocap()}
      >
        <span class="dot mocap-dot" aria-hidden="true" />
        {label()}
      </button>
    </Show>
  )
}

export function VoiceMotionBar(props: Props) {
  return (
    <Show when={props.active && props.spinState !== 'unsupported' && props.spinState !== 'off'}>
      <div class="voice-motion-bar">
        <Show
          when={props.spinState === 'calibrating' || props.spinState === 'armed'}
          fallback={
            <div class="voice-motion-meta">
              <span>
                {props.spinState === 'denied'
                  ? 'Mocap denied — reload tab to allow'
                  : 'Mocap paused — tap once to arm spin-to-send'}
              </span>
              <button
                type="button"
                class="btn btn-primary"
                style={{ 'min-height': '30px', padding: '3px 10px', 'font-size': '11.5px' }}
                onClick={() => void motionController.toggleMocap()}
              >
                {props.spinState === 'denied' ? 'Retry' : 'Enable Mocap'}
              </button>
            </div>
          }
        >
          <svg viewBox="0 0 180 36" class="voice-motion-svg" aria-hidden="true">
            <polyline fill="none" stroke="var(--ok)" stroke-width="1.5" points={polyline(props.series, p => p.peakDps, 900)} />
            <polyline fill="none" stroke="var(--warn)" stroke-width="1.5" points={polyline(props.series, p => p.degrees, 1000)} />
          </svg>
          <div class="voice-motion-meta">
            <span>
              {props.calibrating
                ? `Toss cal · max ${Math.round(props.calStats.maxPeakDps)}dps / ${Math.round(props.calStats.maxDegrees)}° (${props.calStats.hits} hits)`
                : props.spinState === 'calibrating'
                  ? 'Motion calibrating…'
                  : `Toss to send · p${Math.round(props.peakDps)} d${Math.round(props.degrees)}°`}
            </span>
            <button
              type="button"
              class={`btn ${props.calibrating ? 'btn-primary' : 'btn-ghost'}`}
              style={{ 'min-height': '26px', padding: '2px 8px', 'font-size': '11px' }}
              onClick={() => props.onToggleCal()}
              title="Test toss/spin threshold without sending"
            >
              Cal
            </button>
          </div>
        </Show>
      </div>
    </Show>
  )
}
