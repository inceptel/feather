import { createEffect, createSignal, ErrorBoundary, Match, onCleanup, onMount, Show, Switch } from 'solid-js'
import { Ellipsis, Inbox as InboxIcon, MessagesSquare, PanelsTopLeft, WifiOff } from 'lucide-solid'
import { createQuickSend } from '../quick/send'
import { QuickDock, QuickLayer } from '../quick/QuickSend'
import { ChatGlyph } from './ChatGlyph'
import { pageTitle } from '../lib/pageTitle'
import { DockItem, Empty } from './controls'
import { Conversation } from './Conversation'
import type { SearchTarget } from './Find'
import { Inbox, More, installState } from './HomePages'
import { Library, createLibrary } from './Library'
import { titleFor } from './library'
import { NewChat } from './Menus'
import type { Home } from './routes'
import { createDesk, createDirectory } from './state'
import { Tabs } from './Tabs'
import '@fontsource-variable/inter/index.css'
import './phone.css'
import './library.css'
import './conversation.css'
import './reader.css'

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
  const quick = createQuickSend(s => {
    target = undefined
    directory.include(s)
    desk.chat(s.id)
  },directory.schedule)
  const install = installState()
  const home = () => desk.route().home
  const [creating, setCreating] = createSignal(location.hash === '#new')
  let search = location.hash === '#search'
  let target: { id: string; search: SearchTarget } | undefined
  function select(view: Home) {
    target = undefined
    search = false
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
  return <main class="phone">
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
          <Switch fallback={<Library quick={quick} desk={desk} directory={directory} model={library} focus={search} start={() => setCreating(true)} find={find}/>}>
            <Match when={home() === 'tabs'}><Tabs desk={desk} directory={directory}/></Match>
            <Match when={home() === 'inbox'}><Inbox desk={desk} directory={directory} notify={notify}/></Match>
            <Match when={home() === 'more'}>
              <More install={install} archive={() => {
                library.setQuery(''); library.setArchive(true); library.scroll = 0
                select('chats')
              }} refresh={() => { directory.reload(); notify('Refreshing chats…') }}/>
            </Match>
          </Switch>
          <nav class="phone-dock" aria-label="Feather">
            <DockItem label="Chats" active={home() === 'chats'} press={() => select('chats')}><MessagesSquare/></DockItem>
            <DockItem label="Tabs" active={home() === 'tabs'} count={desk.ws().groups.reduce((n,g) => n+g.tabs.length,0)}
              press={() => select('tabs')}><PanelsTopLeft/></DockItem>
            <QuickDock quick={quick}/>
            <DockItem label="Inbox" active={home() === 'inbox'} count={directory.unread()} press={() => select('inbox')}><InboxIcon/></DockItem>
            <DockItem label="More" active={home() === 'more'} press={() => select('more')}><Ellipsis/></DockItem>
          </nav>
        </>
      }>{id =>
        <Conversation quick={quick} id={id} desk={desk} directory={directory} notify={notify} back={() => select('chats')} search={consumeTarget(id)}/>
      }</Show>
      <Show when={creating()}><NewChat desk={desk} directory={directory} dismiss={() => setCreating(false)}/></Show>
    </ErrorBoundary>
    <QuickLayer quick={quick} sessions={directory.sessions()} avatar={s =>
      <ChatGlyph icon={directory.icons.icon(s.id,s.title)} agent={s.agent} live={s.hasTmux || s.isActive}/>}/>
    <Show when={toast()}><div class="phone-toast" role="status">{toast()}</div></Show>
  </main>
}
