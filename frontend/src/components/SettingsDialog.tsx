import { onCleanup, onMount, type JSX } from 'solid-js'
import { Bell, ChevronRight, Type, X } from 'lucide-solid'
import { ChatHelpers } from '../replies/ChatHelpers'
import { fontName } from '../lib/fonts'
import { KeyboardBumpControl } from './KeyboardBumpControl'
import '../styles/settings-dialog.css'

export function SettingsRows(props: { alerts: () => void; fonts: () => void; children?: JSX.Element }) {
  return <>
    <button class="menu-line" onClick={props.alerts}><Bell/><span>Phone alerts</span><ChevronRight size={17}/></button>
    {props.children}
    <button class="menu-line" aria-label="Font" onClick={props.fonts}><Type/><span>Font</span><small>{fontName()}</small><ChevronRight size={17}/></button>
    <KeyboardBumpControl/>
    <ChatHelpers/>
  </>
}

export function SettingsDialog(props: { title: string; closeLabel?: string; closing?: boolean; dismiss: () => void; children: JSX.Element }) {
  let dialog!: HTMLDialogElement
  onMount(() => {
    dialog.showModal()
    onCleanup(() => dialog.close())
  })
  return <dialog ref={dialog} class="settings-dialog modal-box" classList={{ closing: props.closing }} inert={props.closing} aria-label={props.title}
    onClick={e => { if (e.target === dialog) props.dismiss() }}
    onCancel={e => { e.preventDefault(); props.dismiss() }}>
    <div>
      <header><strong>{props.title}</strong>
        <button class="btn btn-ghost btn-icon" aria-label={props.closeLabel || 'Close settings'} onClick={props.dismiss}><X size={20}/></button>
      </header>
      {props.children}
    </div>
  </dialog>
}
