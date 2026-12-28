import { Bug } from 'lucide-solid'
import { BugFiledToast, BugReportModal, createBugReporter } from '../components/BugReportModal'
import { createAgentList } from '../lib/useAgents'
import { createComputed, createEffect, createSignal, ErrorBoundary, Match, on, onCleanup, onMount, Show, Switch } from 'solid-js'
import { ChevronLeft, Ellipsis, Inbox as InboxIcon, MessagesSquare, PanelsTopLeft, Sun, WifiOff } from 'lucide-solid'
import { createQuickSend } from '../quick/send'
import { QuickDock, QuickLayer } from '../quick/QuickSend'
import { ChatGlyph } from './ChatGlyph'
import { hasToday } from '../lib/navigation'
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
import { Tabs } from './Tabs'
import { createToday, TodayView } from './Today'
import './phone.css'
import './library.css'
import './conversation.css'
import './reader.css'
import './motion.css'
import './wide.css'

declare const __BUILD_VERSION__: string
export default function MobileApp() {
  const [toast, setToast] = createSignal('')
  const [offline, setOffline] = createSignal(!navigator.onLine)
  let timer: ReturnType<typeof setTimeout>
  function notify(message: string) {
    clearTimeout(timer)
    setToast(message)
    timer = setTimeout(() => setToast(''), 3300)
  }
  const library = createLibrary()
  const desk = createDesk(notify)
  const directory = createDirectory(desk)
  const withToday = hasToday()
  const quick = createQuickSend(s => {
    target = undefined
    directory.include(s)
    desk.chat(s.id)
  },directory.schedule,true)
  const { agents } = createAgentList()
  const bugs = createBugReporter({
    getRouteKind: () => desk.sid() ? 'chat' : home() || 'chats',
    getSessionId: () => desk.sid() || null,
    getSessionTitle: () => directory.get(desk.sid() || '')?.title || null,
    buildVersion: typeof __BUILD_VERSION__ !== 'undefined' ? __BUILD_VERSION__ : '',
    onFiled: directory.reload,
  })
  const capture = () => void bugs.capture()
  const install = installState()
  const today = withToday ? createToday() : undefined
  const home = () => {
    const view = desk.route().home
    return view === 'inbox' || view === 'today' ? withToday ? 'today' : 'inbox' : view
  }
  const [creating, setCreating] = createSignal(location.hash === '#new')
  let search = location.hash === '#search'
  let target: { id: string; search: SearchTarget } | undefined
  function select(view: Home) {
    target = undefined
    search = false
    if (view === 'today' && home() === 'today') today?.show()
    if (view === 'chats' && home() === 'chats') {
      library.setArchive(false)
      library.setQuery('')
      library.setFilter('Recent')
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

  const tabsItem = () => <DockItem label="Tabs" active={home() === 'tabs'} count={desk.ws().groups.reduce((n,g) => n+g.tabs.length,0)}
    press={() => select('tabs')}><PanelsTopLeft/></DockItem>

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
    <Show when={today && (today.ready() || home() === 'today')}><TodayView today={today!} active={home() === 'today'}/></Show>
    <ErrorBoundary fallback={(error,reset) => {
      console.error('[mobile] view failed', error)
      return <Empty title="This view couldn’t load">
        <button class="primary" onClick={reset}>Try again</button>
        <button class="text-btn" onClick={() => { select('chats'); reset() }}>Back to chats</button>
      </Empty>
    }}>
      <Show keyed when={desk.sid()} fallback={
        <>
          <Switch fallback={<Library quick={quick} desk={desk} directory={directory} model={library} focus={search} start={() => setCreating(true)} find={find}/>}>
            <Match when={home() === 'today'}><></></Match>
            <Match when={home() === 'tabs'}><Tabs desk={desk} directory={directory}/></Match>
            <Match when={home() === 'inbox'}><InboxView refreshTick={directory.inboxTick()} onUnreadChange={directory.setUnread} onOpenChat={id => desk.chat(id)}/></Match>
            <Match when={home() === 'usage'}>
              <CostsView onOpenChat={id => desk.chat(id)}
                head={<Round label="Back to More" press={() => select('more')}><ChevronLeft size={22}/></Round>}/>
            </Match>
            <Match when={home() === 'more'}>
              <More install={install} capture={capture} alerts={() => { today?.show('alerts'); select('today') }} usage={() => select('usage')} archive={() => {
                library.setQuery(''); library.setArchive(true); library.scroll = 0
                select('chats')
              }} refresh={() => { directory.reload(); notify('Refreshing chats…') }}/>
            </Match>
          </Switch>
          <Dock label="Feather">
            <DockItem label="Chats" active={home() === 'chats'} press={() => select('chats')}><MessagesSquare/></DockItem>
            <Show when={!today} fallback={<>
              <DockItem label="Today" active={home() === 'today'} count={today!.count()} press={() => select('today')}><Sun/></DockItem>
              <QuickDock quick={quick}/>
              {tabsItem()}
            </>}>
              {tabsItem()}
              <QuickDock quick={quick}/>
              <DockItem label="Inbox" active={home() === 'inbox'} count={directory.unread()} press={() => select('inbox')}><InboxIcon/></DockItem>
              <button type="button" aria-label="Screenshot bug report" disabled={bugs.capturing()} onClick={capture}><span><Bug/></span>Report</button>
            </Show>
            <DockItem label="More" active={home() === 'more' || home() === 'usage'} press={() => select('more')}><Ellipsis/></DockItem>
          </Dock>
        </>
      }>{id =>
        <Conversation capture={capture} quick={quick} id={id} desk={desk} directory={directory} notify={notify} back={() => select('chats')} search={consumeTarget(id)}/>
      }</Show>
      <Show when={creating()}><NewChat desk={desk} directory={directory} dismiss={() => setCreating(false)}/></Show>
    </ErrorBoundary>
    <BugReportModal draft={bugs.draft()} agents={agents} onClose={bugs.close} onFiled={bugs.handleFiled} />
    <BugFiledToast notice={bugs.notice()} onOpenChat={id => desk.chat(id)} onOpenInbox={() => select('inbox')} onDismiss={bugs.dismissNotice} />
    <QuickLayer quick={quick} sessions={directory.sessions()} avatar={s =>
      <ChatGlyph icon={directory.icons.icon(s.id,s.title)} agent={s.agent} live={s.hasTmux || s.isActive}/>}/>
    <Show when={toast()}><div class="phone-toast" role="status">{toast()}</div></Show>
  </main>
}
