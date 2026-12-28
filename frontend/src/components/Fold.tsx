import { Show, type JSX } from 'solid-js'
import { createPresence } from '../lib/presence'

/** Opens and closes by height. Closed content leaves the page, so it can't be tabbed into. */
export function Fold(props: { open: boolean; class?: string; children: JSX.Element }) {
  const { shown } = createPresence(() => props.open, 280)
  return <div class={'fold ' + (props.class || '')} classList={{ open: props.open }}>
    <div class="fold-inner" inert={!props.open}><Show when={shown()}>{props.children}</Show></div>
  </div>
}
