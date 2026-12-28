import { ChatLink } from '../components/ChatLink'
import { createSignal, For, Show } from 'solid-js'
import { ChevronRight, Ellipsis, MessageSquareText, PanelsTopLeft, X } from 'lucide-solid'
import type { Desk, Directory } from './state'
import { agentName, titleFor } from './library'
import { tabTree, type Group } from './workspace'
import { ChatGlyph } from './ChatGlyph'
import { Empty, FileGlyph, fileInfo, Round, Sheet } from './controls'

export function Tabs(props: { desk: Desk; directory: Directory }) {
  const { desk, directory } = props
  const [closing, setClosing] = createSignal<Group>()
  const name = (id: string) => titleFor(directory.get(id), 'Chat · ' + id.slice(0,8))
  return <section class="scroll tab-list">
    <Show when={!desk.sid()} fallback={<h2 class="section-label">This chat</h2>}>
      <header class="view-name"><h1>Tabs</h1><PanelsTopLeft/></header>
    </Show>
    <For each={desk.ws().groups} fallback={
      <Empty icon={<PanelsTopLeft />} title="No chats opened here yet">
        Open a chat to start a group. Files and links you follow stay with it.
        <button class="primary" onClick={() => desk.go({ home: 'chats' })}>See chats</button>
      </Empty>
    }>{(g, i) => <><Show when={desk.sid() && i() === 1}><h2 class="section-label">Other chats</h2></Show>
      <article class="tab-group" classList={{ current: g.id === desk.sid() }}>
        <div class="tab-parent">
          <ChatLink chatId={g.id} open={() => desk.chat(g.id)} class="hit-row">
            <ChatGlyph icon={directory.icons.icon(g.id,name(g.id))} agent={directory.get(g.id)?.agent}
              live={directory.get(g.id)?.hasTmux || directory.get(g.id)?.isActive} />
            <span class="hit-body">
              <strong>{name(g.id)}</strong>
              <small>{agentName(directory.get(g.id)?.agent || '')}<i />{g.tabs.length ? g.tabs.length + (g.tabs.length === 1 ? ' tab' : ' tabs') : 'Chat only'}</small>
            </span>
          </ChatLink>
          <Round label={'Manage ' + name(g.id)} press={() => setClosing(g)}><Ellipsis size={21}/></Round>
        </div>
        <Show when={!g.tabs.length && g.id === desk.sid()}>
          <button class="go-files" onClick={() => desk.chat(g.id,'files')}>Browse files and links <ChevronRight size={17}/></button>
        </Show>
        <For each={tabTree(g.tabs)}>{row =>
          <div class="tab-child" style={{ '--nest': Math.min(4, row.level) }} data-level={row.level}>
            <button class="hit-row" onClick={() => desk.selectTab(g.id, row.tab.id)}>
              <FileGlyph resource={row.tab} />
              <span class="hit-body"><strong>{row.tab.title}</strong><small>{fileInfo(row.tab)}</small></span>
            </button>
            <Round label={'Close ' + row.tab.title} press={() => desk.close(g.id, row.tab.id)}><X size={17}/></Round>
          </div>
        }</For>
      </article>
    </>}</For>
    <Show when={closing()}>{g =>
      <Sheet title={name(g().id)} dismiss={() => setClosing(undefined)}>
        <p>Closing this group removes its tabs from this device. The conversation, draft and terminal stay available.</p>
        <button class="menu-line" onClick={() => { desk.chat(g().id); setClosing(undefined) }}><MessageSquareText/>Return to chat</button>
        <button class="menu-line rose" onClick={() => { desk.dismiss(g().id); setClosing(undefined) }}><X/>Close group</button>
      </Sheet>
    }</Show>
  </section>
}
