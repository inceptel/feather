import { Show } from 'solid-js'
import { Network, SpellCheck } from 'lucide-solid'
import { useCapabilities } from '../lib/capabilities'
import { helperPreference } from './liaison'
import './replies.css'

export function ChatHelpers() {
  const jobs = helperPreference('sidecars')
  const typing = helperPreference('typing')
  const capabilities = useCapabilities()
  return <section class="chat-helpers" aria-label="All direct chats in this browser">
    <label class="menu-line">
      <Network/>
      <span>Longer jobs in sidecars<small>Workers see your request and use extra model allowance.</small></span>
      <input type="checkbox" role="switch" checked={jobs.enabled()} disabled={jobs.unavailable()}
        onChange={e => jobs.change(e.currentTarget)}/>
    </label>
    <Show when={capabilities()?.typing || typing.enabled()}>
      <label class="menu-line">
        <SpellCheck/>
        <span>Live AI autocorrect<small>Send draft text, title, quotes and recent messages to Codex as you type, using model allowance.</small></span>
        <input type="checkbox" role="switch" checked={typing.enabled()} disabled={typing.unavailable()}
          onChange={e => typing.change(e.currentTarget)}/>
      </label>
    </Show>
    <Show when={capabilities() && !capabilities()?.typing}><p>Live typing is unavailable on this server.</p></Show>
    <Show when={jobs.unavailable() || typing.unavailable()}><p role="alert">Couldn’t save changes in this browser.</p></Show>
  </section>
}
