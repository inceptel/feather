// Small, monochrome action icons inherit the host button's theme.
const paths = {
  reply: 'M10 5 3 12l7 7v-4h3q6 0 8 4 0-10-11-10Z',
  like: 'M3 10h4v11H3Z M7 11l5-8q3-1 3 3l-1 4h5q3 0 2 4l-2 6q0 1-2 1H7',
  close: 'M6 6l12 12M6 18 18 6',
  mic: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0Z M5 10v1a7 7 0 0 0 14 0v-1M12 18v4',
  stop: 'M5 5h14v14H5Z',
  send: 'M12 21V4m-7 7 7-7 7 7',
  open: 'M3 12h17m-7-7 7 7-7 7',
  ask: 'M4 13 14 2l-2 8h8L10 22l2-9Z',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  check: 'm4 12 5 5L20 6',
  busy: 'M21 12a9 9 0 1 1-9-9',
  undo: 'm8 4-5 5 5 5M3 9h12a5 5 0 0 1 0 10h-4',
}
export function ActionIcon(props:{name:keyof typeof paths; size?:number; filled?:boolean; class?:string}) {
  return <svg viewBox="0 0 24 24" width={props.size || 18} height={props.size || 18} aria-hidden="true"
    class={props.class} fill={props.filled ? 'currentColor':'none'} stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d={paths[props.name]}/>
  </svg>
}
