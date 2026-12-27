// The surrounding buttons provide the accessible names.
function icon(path: string) {
  return (props: { size: number }) =>
    <svg aria-hidden="true" width={props.size} height={props.size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={path} />
    </svg>
}

const circle = 'M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20Z'
const check = 'M7 12l3 3 7-7'
export const Check = icon(check)
export const Circle = icon(circle)
export const CircleCheck = icon(circle + check)
export const Camera = icon('M3 7h5l2-3h4l2 3h5v13H3ZM12 10a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7Z')
export const Maximize2 = icon('M14 4h6v6m0-6-6 6M10 20H4v-6m0 6 6-6')
export const Minimize2 = icon('M20 10h-6V4m0 6 6-6M4 14h6v6m0-6-6 6')
export const Pin = icon('M7 3h10M9 3v7l-4 5h14l-4-5V3M12 15v6')
export const PinOff = icon('M3 3l18 18M9 3h8m-2 0v7l3 4M9 10l-4 5h10M12 15v6')
export const X = icon('M6 6l12 12M6 18 18 6')
