import { For, Show } from 'solid-js'
import type { SessionItem } from '../api'
import { shortTime, titleFor } from '../mobile/library'
import { ChatLink } from './ChatLink'
import { Icon } from './Icon'
import { ChatDetails } from './LibraryRow'

export function SidebarChatRow(props: {
  chat: SessionItem
  active: boolean
  frontFirst: boolean
  seen?: number
  onOpen: () => void
}) {
  const s = props.chat
  const title = titleFor(s)
  const suffix = () => props.frontFirst ? '/files' : ''
  return <div class="chat-choice">
    <ChatLink chatId={s.id} suffix={suffix()} class={`chat-row ${props.active ? 'active' : ''}`} open={props.onOpen}>
      <div class="chat-row-top">
        <span class="chat-row-title" title={title}>{title}</span>
        <span class="chat-row-time">{shortTime(s.updatedAt)}
          <Show when={props.seen && Date.parse(s.updatedAt) > props.seen}><span class="dot dot-live" aria-label="Updated"/></Show>
        </span>
      </div>
      <ChatDetails chat={s} desktop/>
      <Show when={s.match}>{m =>
        <div class="chat-row-snippet"><For each={m().snippet}>{p => p.match ? <mark>{p.text}</mark> : p.text}</For></div>
      }</Show>
    </ChatLink>
    <Show when={!s.archived}>
      <a class="chat-new-tab" href={'#' + s.id + suffix()} target="_blank" rel="noopener" title="Open chat in new tab" aria-label={'Open ' + title + ' in new tab'}><Icon name="open" size={17}/></a>
    </Show>
  </div>
}
