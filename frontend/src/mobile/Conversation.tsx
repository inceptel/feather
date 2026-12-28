import { createReplies, Replies } from '../replies/desk'
import { LiveThread } from '../live/LiveThread'
import { hasToday } from '../lib/navigation'
import { Bug } from 'lucide-solid'
import { createEffect, createMemo, createSignal, ErrorBoundary, lazy, Match, onCleanup, onMount, Show, Suspense, Switch, untrack } from 'solid-js'
import { ChevronLeft, Ellipsis, FolderOpen, MessageCircle, PanelsTopLeft, SquareTerminal } from 'lucide-solid'
import { QuickDock } from '../quick/QuickSend'
import type { QuickSend } from '../quick/send'
import { resumeChat, type SessionItem } from '../api'
import { Composer } from '../components/Composer'
import { MessageView } from '../components/MessageView'
import { ModelLabel } from '../components/ModelLabel'
import { bookmarked } from '../lib/navigation'
import { deliverFile, fetchLocalFile } from '../lib/fileTransfer'
import { apiUrl } from '../lib/path'
import { createChatSession } from '../lib/useChatSession'
import { ChatGlyph } from './ChatGlyph'
import { Dock, DockItem, Empty, Round, Warning } from './controls'
import { Files } from './Files'
import { Find, type SearchTarget } from './Find'
import { agentName, titleFor } from './library'
import { linkClick } from './links'
import { ChatHelpers } from '../replies/ChatHelpers'
import { ChatMenu } from './Menus'
import { Reader } from './Reader'
import type { ChatPage } from './routes'
import type { Desk, Directory } from './state'
import { Tabs } from './Tabs'
import { fileName, fileResource, type Resource } from './workspace'

const Terminal = lazy(() => import('../components/Terminal').then(m => ({ default: m.Terminal })))

function Console(props: { id: string; session?: SessionItem; directory: Directory }) {
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  async function resume() {
    if (busy()) return
    setBusy(true); setError('')
    try {
      await resumeChat(props.id)
      await props.directory.refresh()
    } catch (e) {
      console.warn('[terminal] could not resume',e)
      setError('Couldn’t resume this terminal.')
    } finally { setBusy(false) }
  }
  return <Suspense fallback={<p class="caption">Loading terminal…</p>}>
    <Show when={props.session?.hasTmux || props.session?.isActive} fallback={
      <Empty icon={<SquareTerminal/>} title={!props.session ? 'Checking terminal…' : 'Terminal is idle'}>
        <Show when={props.directory.error() || error()}><p>{error() || props.directory.error()}</p></Show>
        <Show when={props.session && !props.session.archived} fallback={
          <button class="text-btn" onClick={props.directory.reload}>Check again</button>
        }>
          <button class="primary" disabled={busy()} onClick={() => void resume()}>{busy() ? 'Resuming…' : 'Resume terminal'}</button>
        </Show>
      </Empty>
    }>
      <Terminal sessionId={props.id} agent={props.session?.agent} onDisconnected={props.directory.schedule}/>
    </Show>
  </Suspense>
}

export function Conversation(props: {
  capture: () => void
  quick: QuickSend; desk: Desk; directory: Directory; id: string; search?: SearchTarget
  notify: (message: string) => void; back: () => void
}) {
  const { desk, directory: dir, id } = props
  const replies = createReplies(() => id)
  const [helpers, setHelpers] = createSignal(false)
  const [menu, setMenu] = createSignal(false)
  const [promptsOnly, setPromptsOnly] = createSignal(false)
  const [finding, setFinding] = createSignal<SearchTarget | undefined>(props.search)
  const [folder, setFolder] = createSignal<string | null>(null)
  const [tick, setTick] = createSignal(0)
  const [extra, setExtra] = createSignal<SessionItem | undefined>(bookmarked(id))
  const [unknown, setUnknown] = createSignal(false)
  let thread!: HTMLDivElement
  const session = () => dir.get(id) || extra()
  const page = createMemo(() => desk.route().page || 'chat')
  const go = (page: ChatPage) => desk.chat(id, page)
  const chat = createChatSession({
    currentChatId: () => id,
    onFrontUpdated: () => setTick(i => i+1),
    onSessionsChanged: dir.schedule,
  })
  props.quick.connect(() => id,(target,text,key) => {
    setFinding(undefined)
    setPromptsOnly(false)
    return chat.handleSend(target,text,key)
  },chat.reload)
  async function send(target: string, text: string, messageId: string) {
    setPromptsOnly(false) // the reply should be seen
    await chat.handleSend(target, text, messageId)
    dir.schedule()
  }
  const title = () => titleFor(session(), dir.pending() ? 'Opening…' : 'Chat · ' + id.slice(0,8))
  let pendingFile: { path: string; file: File } | null = null
  async function downloadFile(path: string) {
    try {
      let file = pendingFile?.path === path ? pendingFile.file : null
      if (!file) {
        props.notify('Preparing ' + fileName(path) + '…')
        file = await fetchLocalFile(path, fileName(path))
        pendingFile = { path, file }
      }
      const outcome = await deliverFile(file)
      if (outcome === 'needs-tap') props.notify('Ready — tap link again to save')
      else pendingFile = null
    } catch (e) {
      console.warn('[chat] file download failed', e)
      props.notify('Couldn’t download ' + fileName(path))
    }
  }
  const open = (resource: Resource) => desk.show(id, resource)
  const click = (event: MouseEvent) => linkClick(event, session()?.cwd || '', open, path => void downloadFile(path))
  const status = () => {
    if (chat.streamStatus() === 'reconnecting') return 'Reconnecting…'
    if (chat.working()) return 'Working'
    if (session()?.archived) return 'Archived'
    if (session()?.hasTmux || session()?.isActive) return 'Live'
    return ''
  }
  onMount(() => {
    thread.addEventListener('click', click, true)
    onCleanup(() => thread.removeEventListener('click', click, true))
  })
  // Direct bookmarks can point at sessions hidden from the normal list.
  createEffect(() => {
    if (dir.get(id) || dir.pending() || dir.error()) return
    const ac = new AbortController()
    void fetch(apiUrl('/api/sessions?includeArchived=1&limit=1&id=' + encodeURIComponent(id)), { signal: ac.signal })
      .then(async r => {
        if (!r.ok) throw new Error('Can’t resolve chat')
        const item: SessionItem | undefined = (await r.json()).sessions[0]
        if (ac.signal.aborted) return
        if (item?.id === id) { setExtra(item); setUnknown(false) }
        else if (item) desk.go({ sid: item.id, page: 'chat' },true)
        else setUnknown(true)
      }).catch(e => { if (!ac.signal.aborted) console.warn('[chat] session check failed',e) })
    onCleanup(() => ac.abort())
  })
  createEffect(() => {
    const s = session()
    if (s && page() === 'chat' && chat.historyStatus() === 'ready') desk.markSeen(id, Date.parse(s.updatedAt))
  })
  createEffect(() => { page(); setMenu(false) })
  function refresh() { chat.reload(); dir.reload(); setTick(n => n+1) }
  function returnToChat() {
    if (page() === 'chat') refresh()
    else { go('chat'); if (chat.historyStatus() !== 'loading') chat.reload() }
  }
  return <>
    <Show when={page() !== 'read'}>
      <header class="conversation-head">
        <button class="back-chats" aria-label="Chats" onClick={props.back}><ChevronLeft size={20}/><span>Chats</span></button>
        <button class="chat-info" onClick={() => setMenu(true)}>
          <strong>{title()}</strong><small class="chat-summary">
            <span class="chat-harness">
              <Show when={session()}><ChatGlyph compact icon={dir.icons.icon(id,title())} agent={session()?.agent}/></Show>
              {agentName(session()?.agent || '')}
              <Show when={status()}><i/>{status()}</Show>
              <Show when={session()?.autopilot?.enabled}><i/>Auto on</Show>
            </span>
            <Show when={dir.modelFor(id)}>{info=><ModelLabel info={info()}/>}</Show>
          </small>
        </button>
        <Show when={!hasToday()}><button class="phone-report" type="button" aria-label="Screenshot bug report" onClick={props.capture}><Bug size={19}/></button></Show>
        <Round label="Chat actions" press={() => setMenu(true)}><Ellipsis size={22}/></Round>
      </header>
    </Show>
    <div class="conversation-stack">
      <div class="thread" ref={thread} classList={{ under: page() !== 'chat' }} inert={page() !== 'chat'}>
        <Show when={unknown() && !session()}><Warning text="This chat isn’t available." retry={() => location.reload()} /></Show>
        <Show when={finding()}>{target =>
          <Find target={target()} chat={chat} active={page() === 'chat'} root={() => thread} close={() => setFinding(undefined)} />
        }</Show>
        <Replies.Provider value={replies}><LiveThread sessionId={id} active={page()==='chat' && !menu() && !helpers() && !props.quick.mode()}>
          <MessageView sessionId={id} agent={session()?.agent} inAppFiles
            onAnswer={session() && !session()?.archived ? send : undefined} cwd={session()?.cwd}
            messages={chat.messages()} hasMore={chat.hasMore()} loadingMore={chat.loadingMore()}
            historyStatus={chat.historyStatus()} onRetry={chat.reload} olderFailed={chat.olderFailed()}
            onLoadMore={chat.handleLoadMore} onOpenFile={(path, line) => open(fileResource(path, '', line))}
            liveStreamText={chat.liveStream()} working={chat.working()} activeToolIntent={chat.activeIntent()}
            promptsOnly={promptsOnly()} onExitPromptsOnly={() => setPromptsOnly(false)} />
          <Show when={!session()?.archived}>
            <Composer sessionId={id} phone context={{session:session(),title:session()?.title||'',messages:chat.messages()}} visible={page() === 'chat'} disabled={!session()} onSend={send}/>
          </Show>
        </LiveThread></Replies.Provider>
      </div>
      <ErrorBoundary fallback={(e,reset) => {
        console.warn('[chat] view unavailable',e)
        return <Empty title="Couldn’t load this view"><button class="primary" onClick={reset}>Try again</button></Empty>
      }}>
        <Switch>
          <Match when={page() === 'files'}>
            <Files id={id} thread={thread} cwd={session()?.cwd || ''} tick={tick()} revision={chat.messages().length}
              folder={folder()} browse={setFolder} open={open}/>
          </Match>
          <Match when={page() === 'terminal'}><Console id={id} session={session()} directory={dir}/></Match>
          <Match when={page() === 'tabs'}><Tabs desk={desk} directory={dir}/></Match>
          <Match when={page() === 'read'}>
            <Show keyed when={desk.child()?.id}>{_childId =>
              <Reader desk={desk} directory={dir} chatId={id} tab={untrack(desk.child)!} notify={props.notify} download={path => void downloadFile(path)}/>
            }</Show>
          </Match>
        </Switch>
      </ErrorBoundary>
    </div>
    <Dock label="Conversation">
      <DockItem label="Chat" active={page() === 'chat'} press={returnToChat}><MessageCircle/></DockItem>
      <DockItem label="Terminal" active={page() === 'terminal'} press={() => go('terminal')}><SquareTerminal/></DockItem>
      <QuickDock quick={props.quick}/>
      <DockItem label="Files" active={page() === 'files'} press={() => go('files')}><FolderOpen/></DockItem>
      <DockItem label="Tabs" active={page() === 'tabs' || page() === 'read'} count={desk.group()?.tabs.length} press={() => go('tabs')}>
        <PanelsTopLeft/>
      </DockItem>
    </Dock>
    <Show when={helpers()}><ChatHelpers session={session()} close={() => setHelpers(false)}/></Show>
    <Show when={menu()}>
      <ChatMenu helpers={() => setHelpers(true)} capture={props.capture} desk={desk} directory={dir} id={id} dismiss={() => setMenu(false)}
        find={() => { go('chat'); setPromptsOnly(false); setFinding({ text: '' }) }}
        promptsOnly={promptsOnly()} prompts={() => { go('chat'); setFinding(undefined); setPromptsOnly(v => !v) }} refresh={refresh} notify={props.notify}/>
    </Show>
  </>
}
