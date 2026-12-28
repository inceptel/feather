import { Show, createSignal, onCleanup } from 'solid-js'
import { motionController } from '../lib/motionPermission'
import { Icon } from './Icon'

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

export function MocapMenuItem(props: { onDone: () => void }) {
  const [snap, setSnap] = createSignal(motionController.getSnapshot())
  const unsub = motionController.subscribe(setSnap)
  onCleanup(unsub)

  const statusText = () => {
    const s = snap()
    if (s.armed) return 'On'
    if (s.permission === 'denied') return 'Denied'
    if (s.permission === 'unknown') return 'Enable'
    return 'Off'
  }

  const dotClass = () => {
    const s = snap()
    if (s.armed) return 'mocap-on'
    if (s.permission === 'denied') return 'mocap-denied'
    if (s.permission === 'unknown') return 'mocap-prompt'
    return ''
  }

  return (
    <Show when={snap().supported}>
      <button
        type="button"
        class={`overflow-item overflow-mocap ${dotClass()}`}
        onClick={() => {
          void motionController.toggleMocap()
          props.onDone()
        }}
      >
        <Icon name="spin" size={17}/>
        <span style={{ flex: '1' }}>Mocap (spin)</span>
        <span class="mocap-state">{statusText()}</span>
      </button>
    </Show>
  )
}

export function VoiceMotionBar(props: Props) {
  return (
    <Show when={props.active && (props.spinState === 'calibrating' || props.spinState === 'armed')}>
      <div class="voice-motion-bar">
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
      </div>
    </Show>
  )
}
