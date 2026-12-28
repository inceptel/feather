import { onCleanup, onMount, type JSX } from 'solid-js'
import { X } from 'lucide-solid'
import '../styles/settings-dialog.css'

export function SettingsDialog(props: { title: string; dismiss: () => void; children: JSX.Element }) {
  let dialog!: HTMLDialogElement
  onMount(() => {
    dialog.showModal()
    onCleanup(() => dialog.close())
  })
  return <dialog ref={dialog} class="settings-dialog modal-box" aria-label={props.title}
    onClick={e => { if (e.target === dialog) props.dismiss() }}
    onCancel={e => { e.preventDefault(); props.dismiss() }}>
    <div>
      <header><strong>{props.title}</strong>
        <button class="btn btn-ghost btn-icon" aria-label="Close settings" onClick={props.dismiss}><X size={20}/></button>
      </header>
      {props.children}
    </div>
  </dialog>
}
