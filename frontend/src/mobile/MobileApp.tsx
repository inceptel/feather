import { BugFiledToast, BugReportModal, createBugReporter } from '../components/BugReportModal'
import { createAgentList } from '../lib/useAgents'
import { createComputed, createEffect, createMemo, createSignal, ErrorBoundary, Match, on, onCleanup, onMount, Show, Switch } from 'solid-js'
import { ChevronLeft, Ellipsis, Inbox as InboxIcon, MessagesSquare, WifiOff } from 'lucide-solid'
import { setTabIcon } from '../lib/featherMark'
import { pageTitle } from '../lib/pageTitle'
import { Dock, DockItem, Empty, Round } from './controls'
import { CostsView } from '../components/CostsView'
import { Conversation } from './Conversation'
import type { SearchTarget } from './Find'
import { InboxView } from '../components/InboxView'
import { More, installState } from './HomePages'
import { Library, createLibrary } from './Library'
import { titleFor } from './library'
import { NewChat } from './Menus'
import type { Home } from './routes'
import { createDesk, createDirectory } from './state'
import './phone.css'
import './library.css'
import './conversation.css'
import './reader.css'
import './motion.css'
import './wide.css'

declare const __BUILD_VERSION__: string
export default function MobileApp() {
  const [toast, setToast] = createSignal<{ message: string; undo?: () => void }>()
  const [offline, setOffline] = createSignal(!navigator.onLine)
  let timer: ReturnType<typeof setTimeout>
  function notify(message: string, undo?: () => void) {
    clearTimeout(timer)
    setToast({ message, undo })
    timer = setTimeout(() => setToast(), undo ? 7000 : 3300)
  }
  const library = createLibrary()
  const desk = createDesk(notify)
  const directory = createDirectory(desk)
  const { agents } = createAgentList()
  const bugs = createBugReporter({
    getRouteKind: () => desk.sid() ? 'chat' : home() || 'chats',
    getSessionId: () => desk.sid() || null,
    getSessionTitle: () => directory.get(desk.sid() || '')?.title || null,
    buildVersion: typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : '',
    onFiled: directory.reload,
  })
  const home = () => desk.route().home
  // Keep the screen beneath More intact, including the selected inbox card and search.
  const page = createMemo<Home>(previous => home() === 'more' ? previous : home() || 'chats', 'chats')
  const capture = () => {
    if (home() === 'more') select(page())
    requestAnimationFrame(() => void bugs.capture())
  }
  const install = installState()
  const [creating, setCreating] = createSignal(location.hash === '#new')
  let search = location.hash === '#search'
  let target: { id: string; search: SearchTarget } | undefined
  function select(view: Home) {
    target = undefined
    search = false
    if (view === 'chats' && home() === 'chats') {
      directory.reload()
      library.setArchive(false)
      library.setQuery('')
      library.setIncludeHelpers(false)
      library.scroll = 0
      document.querySelector('.library-rows')?.scrollTo(0,0)
    }
    desk.go({ home: view })
  }
  function find(id: string, text: string, messageId?: string) {
    target = { id, search: { text, messageId } }
    desk.chat(id)
  }
  function consumeTarget(id: string) {
    const result = target?.id === id ? target.search : undefined
    target = undefined
    return result
  }

  createEffect(() => setTabIcon(!!desk.sid() && !!directory.get(desk.sid()!)?.isActive))
  createEffect(() => {
    const id = desk.sid()
    const chat = id && titleFor(directory.get(id), 'Chat')
    const child = desk.child()
    document.title = pageTitle(child && chat ? child.title + ' · ' + chat : chat)
  })
  onMount(() => {
    if (search || creating()) history.replaceState(null,'','#chats')
    const connected = () => setOffline(false)
    const disconnected = () => setOffline(true)
    const viewport = window.visualViewport
    function resize() {
      const shown = !!viewport && viewport.scale <= 1.01 && window.innerHeight - viewport.height > 150
      document.documentElement.classList.toggle('keyboard', shown)
    }
    viewport?.addEventListener('resize',resize)
    window.addEventListener('online',connected)
    window.addEventListener('offline',disconnected)
    onCleanup(() => {
      clearTimeout(timer)
      viewport?.removeEventListener('resize',resize)
      window.removeEventListener('online',connected)
      window.removeEventListener('offline',disconnected)
    })
  })
  // Screens come in from the side they live on: chats from the right, the list from the left.
  const [arrive, setArrive] = createSignal('rise')
  createComputed(on(() => [desk.sid(), home()] as const, ([chat], before) => {
    const was = before?.[0]
    setArrive(chat && !was ? 'right' : was && !chat ? 'left' : 'rise')
  }, { defer: true }))
  return <main class="phone" data-arrive={arrive()}>
    <Show when={offline()}><div class="offline" role="status"><WifiOff size={16}/>Offline · waiting for connection</div></Show>
    <ErrorBoundary fallback={(error,reset) => {
      console.error('[mobile] view failed', error)
      return <Empty title="This view couldn’t load">
        <button class="primary" onClick={reset}>Try again</button>
        <button class="text-btn" onClick={() => { select('chats'); reset() }}>Back to chats</button>
      </Empty>
    }}>
      <Show keyed when={desk.sid()} fallback={
        <>
          <div class="home-page" hidden={home() === 'more'}>
            <Switch fallback={<Library desk={desk} directory={directory} model={library} focus={search} start={() => setCreating(true)} find={find}/>}>
              <Match when={page() === 'inbox'}><InboxView model={directory.inbox} sessions={directory.sessions()} icon={directory.icons.icon} phone onOpenChat={id => desk.chat(id)}/></Match>
              <Match when={page() === 'usage'}>
                <CostsView onOpenChat={id => desk.chat(id)}
                  head={<Round label="Back to More" press={() => select('more')}><ChevronLeft size={22}/></Round>}/>
              </Match>
            </Switch>
          </div>
          <Show when={home() === 'more'}>
            <More capture={capture} install={install} usage={() => select('usage')} archive={() => {
              library.setQuery(''); library.setArchive(true); library.scroll = 0
              select('chats')
            }}/>
          </Show>
          <Dock label="Feather">
            <DockItem label="Chats" active={home() === 'chats'} press={() => select('chats')}><MessagesSquare/></DockItem>
            <DockItem label="Inbox" active={home() === 'inbox'} count={directory.inbox.count()} press={() => select('inbox')}><InboxIcon/></DockItem>
            <DockItem label="More" active={home() === 'more' || home() === 'usage'} press={() => select('more')}><Ellipsis/></DockItem>
          </Dock>
        </>
      }>{id =>
        <Conversation capture={capture} id={id} desk={desk} directory={directory} notify={notify} back={() => select(desk.fromInbox() ? 'inbox' : 'chats')} search={consumeTarget(id)}/>
      }</Show>
      <Show when={creating()}><NewChat desk={desk} directory={directory} dismiss={() => setCreating(false)}/></Show>
    </ErrorBoundary>
    <BugReportModal draft={bugs.draft()} agents={agents} onClose={bugs.close} onFiled={bugs.handleFiled} />
    <BugFiledToast notice={bugs.notice()} onOpenChat={id => desk.chat(id)} onOpenInbox={() => { directory.inbox.showLatest(); select('inbox') }} onDismiss={bugs.dismissNotice} />
    <Show when={toast()}>{notice =>
      <div class="phone-toast" role="status">{notice().message}
        <Show when={notice().undo}>{undo =>
          <button onClick={() => { const restore = undo(); setToast(); restore() }}>Undo</button>
        }</Show>
      </div>
    }</Show>
  </main>
}
