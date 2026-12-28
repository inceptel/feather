import { Show, type JSX } from 'solid-js'
import { FolderOpen, Pin } from 'lucide-solid'
import type { SessionItem } from '../api'
import { hasDraft } from '../lib/drafts'
import { agentName } from '../mobile/library'
import { ChatGlyph } from '../mobile/ChatGlyph'
import type { ChatIcon } from '../mobile/chatIcons'
import { ChatLink } from './ChatLink'
import '../styles/library-row.css'

export function ChatDetails(props: { chat: SessionItem; desktop?: boolean }) {
  const s = props.chat
  const project = s.cwd?.split('/').filter(Boolean).at(-1)
  return <small class="chat-details">
    <Show when={props.desktop && (s.hasTmux || s.isActive)}><span class="dot dot-live" aria-label="Live"/></Show>
    <Show when={hasDraft(s.id)}><b>Draft</b><i/></Show>
    <span class={props.desktop ? 'badge badge-' + s.agent : ''}>{agentName(s.agent)}</span>
    <Show when={project && !/^(?:new-chat-|user$)/.test(project)}>
      <i/><FolderOpen size={13}/><span>{project}</span>
    </Show>
  </small>
}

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
