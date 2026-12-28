import { createUniqueId } from 'solid-js'
import { FEATHER_BLADE, FEATHER_GRADIENT, FEATHER_QUILL } from '../lib/featherMark'

/** The Feather logo, drawn inline so it stays sharp and can move. */
export function FeatherMark(props: { size?: number; class?: string }) {
  const ink = 'feather-' + createUniqueId()
  return <svg class={'feather-mark ' + (props.class || '')} width={props.size ?? 26} height={props.size ?? 26} viewBox="68 74 366 366" aria-hidden="true">
    <defs><linearGradient id={ink} x1="0.1" x2="0.9" y1="0.9" y2="0">
      <stop stop-color={FEATHER_GRADIENT[0]}/><stop offset="1" stop-color={FEATHER_GRADIENT[1]}/>
    </linearGradient></defs>
    <g fill={`url(#${ink})`}><path d={FEATHER_BLADE}/><path d={FEATHER_QUILL}/></g>
  </svg>
}
