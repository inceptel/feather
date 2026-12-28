import { Show, type JSX } from 'solid-js'
import { Pin } from 'lucide-solid'
import { ChatGlyph } from '../mobile/ChatGlyph'
import type { ChatIcon } from '../mobile/chatIcons'
import { ChatLink } from './ChatLink'
import '../styles/library-row.css'

export function LibraryRow(props: {
  id?: string | null
  title: string
  icon: ChatIcon
  agent?: string
  live?: boolean
  pinned?: boolean
  unread?: boolean
  age: string
  expanded?: boolean
  open: () => void
  children: JSX.Element
}) {
  const body = () => <>
    <ChatGlyph icon={props.icon} agent={props.agent} live={props.live}/>
    <span class="hit-body">
      <span class="hit-title">
        <Show when={props.pinned}><Pin class="mint" size={13} aria-label="Pinned"/></Show>
        <strong>{props.title}</strong>
      </span>
      {props.children}
    </span>
    <span class="age">{props.age}<Show when={props.unread}><i aria-label="Updated"/></Show></span>
  </>
  return <Show when={props.id} fallback={
    <button class="hit-row" aria-expanded={props.expanded} onClick={props.open}>{body()}</button>
  }>
    <ChatLink class="hit-row" chatId={props.id} open={props.open}>{body()}</ChatLink>
  </Show>
}
