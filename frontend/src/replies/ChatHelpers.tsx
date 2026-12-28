import { Show, createSignal, onCleanup, onMount } from 'solid-js'
import { fetchHealth, type SessionItem } from '../api'
import { directChat } from './format'
import { helperPreference } from './liaison'
import { personalTypingActive } from '../writing/typing'
import './replies.css'

export function ChatHelpers(props:{session?:SessionItem|null; close:()=>void}) {
  let dialog!:HTMLDialogElement
  const id = () => props.session?.id || ''
  const jobs = helperPreference('sidecars', id)
  const typing = helperPreference('typing', id)
  const [available,setAvailable] = createSignal<boolean>()
  onMount(() => {
    dialog.showModal()
    void fetchHealth().then(health => setAvailable(health.capabilities?.typing === true))
      .catch(() => setAvailable(false))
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
      <Show when={!personalTypingActive()} fallback={
        <p>Use the AI button beside the message box to switch autocorrect on or off for this browser.</p>
      }>
        <Show when={available() || typing.enabled()} fallback={
          <Show when={available()===false}><p>Live typing is unavailable on this server.</p></Show>
        }>
          <label>
            <input type="checkbox" checked={typing.enabled()} disabled={typing.unavailable()}
              onChange={e=>typing.change(e.currentTarget.checked)} />
            <span><strong>Live AI autocorrect</strong>
              While you type, send up to 250 characters of unfinished text, this chat’s title, a reply excerpt and up to three recent snippets to Codex through this server’s account. Uses model allowance. You can undo changes.
            </span>
          </label>
        </Show>
      </Show>
      <Show when={jobs.unavailable() || typing.unavailable()}><p role="alert">Couldn’t save changes in this browser.</p></Show>
      <button class="btn btn-primary" type="button" onClick={props.close}>Done</button>
    </section>
  </dialog>
}
