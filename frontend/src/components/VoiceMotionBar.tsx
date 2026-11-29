import { Show } from 'solid-js'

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
  spinState: 'off' | 'calibrating' | 'armed' | 'denied' | 'unsupported'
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

export function VoiceMotionBar(props: Props) {
  return (
    <Show when={props.active && props.spinState !== 'unsupported' && props.spinState !== 'denied'}>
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
