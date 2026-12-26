import { Show, onCleanup, onMount } from 'solid-js'
import type { SessionItem } from '../api'
import { directChat } from './format'
import { helperPreference } from './liaison'
import './replies.css'

export function ChatHelpers(props:{session?:SessionItem|null; close:()=>void}) {
  let dialog!:HTMLDialogElement
  const id = () => props.session?.id || ''
  const jobs = helperPreference('sidecars', id)
  onMount(() => {
    dialog.showModal()
    onCleanup(() => dialog.close())
  })
  return <dialog class="chat-helpers" ref={dialog} aria-label="Chat helpers" onKeyDown={e=>e.stopPropagation()}
    onCancel={props.close} onClick={e=>{ if(e.target===dialog) props.close() }}>
    <section>
      <h2>Chat helpers</h2>
      <p>These choices apply to this chat in this browser.</p>
      <Show when={directChat(props.session)}>
        <label>
          <input type="checkbox" checked={jobs.enabled()} disabled={jobs.unavailable()}
            onChange={e=>jobs.change(e.currentTarget.checked)} />
          <span><strong>Longer jobs in sidecars</strong>
            Ask the agent to keep quick replies here and delegate longer requests. Workers may receive your message and quote and use additional model allowance.
          </span>
        </label>
      </Show>
      <Show when={jobs.unavailable()}><p role="alert">Couldn’t save changes in this browser.</p></Show>
      <button class="btn btn-primary" type="button" onClick={props.close}>Done</button>
    </section>
  </dialog>
}
