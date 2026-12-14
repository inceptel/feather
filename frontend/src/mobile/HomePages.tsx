import { ChatLink } from '../components/ChatLink'
import { createMemo, createSignal, For, Show, onCleanup, onMount } from 'solid-js'
import { Archive, ArrowUpRight, Check, ChevronRight, CircleCheck, Download, History, Inbox as InboxIcon,
  LibraryBig, MessagesSquare, Monitor, RefreshCw, Share } from 'lucide-solid'
import { desktopUrl, hasEarlierApp } from '../lib/navigation'
import { renderMarkdown } from '../lib/markdown'
import { markInbox, type InboxCard } from '../api'
import { Empty, Round, Warning } from './controls'
import { shortTime, titleFor } from './library'
import { linkClick } from './links'
import type { Desk, Directory } from './state'

type InstallPrompt = Event & { prompt: () => Promise<unknown>; userChoice: Promise<{ outcome: string }> }
export function installState() {
  const [event, setEvent] = createSignal<InstallPrompt>()
  const standalone = matchMedia('(display-mode: standalone)')
  const [installed, setInstalled] = createSignal(standalone.matches || !!(navigator as Navigator & { standalone?: boolean }).standalone)
  const [err,setErr] = createSignal('')
  const prompt = (e: Event) => { e.preventDefault(); setEvent(e as InstallPrompt) }
  const done = () => { setEvent(undefined); setInstalled(true) }
  onMount(() => {
    window.addEventListener('beforeinstallprompt', prompt)
    window.addEventListener('appinstalled', done)
    onCleanup(() => {
      window.removeEventListener('beforeinstallprompt', prompt)
      window.removeEventListener('appinstalled', done)
    })
  })
  async function install() {
    const offer = event()
    if (!offer) return
    setEvent(undefined)
    try { await offer.prompt(); if ((await offer.userChoice).outcome === 'accepted') done() }
    catch (e) { console.warn('[install] prompt failed', e); setErr('Use your browser’s menu to install Feather.') }
  }
  return { installed, event, install, err }
}

export function Inbox(props: { directory: Directory; desk: Desk; notify: (message: string) => void }) {
  const { desk, directory: dir } = props
  const [onlyUnread, setOnlyUnread] = createSignal(false)
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})
  const list = createMemo(() => dir.inbox().filter(c => !onlyUnread() || c.unread).sort((a,b) =>
    +(b.kind === 'needs_you') - +(a.kind === 'needs_you') || b.updatedAt - a.updatedAt))
  async function toggle(c: InboxCard) {
    try { await markInbox(c.id, { unread: !c.unread }); await dir.refreshInbox() }
    catch (e) { console.warn('[inbox] mark failed',e); props.notify('Couldn’t update the inbox.') }
  }
  return <section class="scroll phone-inbox">
    <header class="view-name"><h1>Inbox</h1><a class="text-btn" href={desktopUrl('inbox')}>Triage <ArrowUpRight size={14}/></a>
      <button class="text-btn" aria-pressed={onlyUnread()} onClick={() => setOnlyUnread(v => !v)}>{onlyUnread() ? 'Show all' : 'Unread only'}</button>
    </header>
    <Show when={dir.inboxError()}><Warning text={dir.inboxError()} retry={dir.refreshInbox}/></Show>
    <For each={list()} fallback={<Show when={!dir.inboxError()}><Empty title="You’re caught up" icon={<InboxIcon/>}/></Show>}>{c =>
      <article class="inbox-row">
        <small><Show when={c.unread}><i aria-label="Unread"/></Show>
          <span>{c.sessionId ? titleFor(dir.get(c.sessionId), c.chatTitle || 'Chat') : c.chatTitle || 'Update'}</span>
          {shortTime(c.updatedAt, dir.clock())}
        </small>
        <Show when={c.kind === 'needs_you'}><b class="sand">Needs you</b></Show>
        <h2>{c.headline}</h2>
        <div class="markdown" classList={{ clipped: !expanded()[c.id] && c.summary?.length > 240 }}
          onClick={e => {
            if (c.sessionId) linkClick(e, dir.get(c.sessionId)?.cwd || '', r => desk.show(c.sessionId!,r))
          }} innerHTML={renderMarkdown(c.summary || '')}/>
        <Show when={c.summary?.length > 240}>
          <button class="text-btn" onClick={() => setExpanded(v => ({...v, [c.id]: !v[c.id]}))}>{expanded()[c.id] ? 'Less' : 'Read more'}</button>
        </Show>
        <Show when={c.question}><p>{c.question}</p></Show>
        <div class="inbox-actions">
          <Show when={c.sessionId} fallback={<a class="text-btn" href={desktopUrl('inbox')}>Full inbox <ArrowUpRight size={16}/></a>}>
            <ChatLink chatId={c.sessionId} class="text-btn" open={() => desk.chat(c.sessionId!)}><MessagesSquare size={18}/>Open chat</ChatLink>
          </Show>
          <button class="text-btn" onClick={() => void toggle(c)}>{c.unread ? <><Check size={16}/>Mark read</> : 'Mark unread'}</button>
        </div>
      </article>
    }</For>
  </section>
}

export function More(props: {
  install: ReturnType<typeof installState>; archive: () => void; refresh: () => void
}) {
  const i = props.install
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  return <section class="scroll more">
    <header class="view-name"><h1>More</h1><Round label="Refresh library" press={props.refresh}><RefreshCw size={19}/></Round></header>
    <article class="install-card">
      <header><img src="./mobile/feather-180.png" alt="" width="50" height="50"/><div>
        <strong>Feather</strong>
        <small>{i.installed() ? <><CircleCheck size={15}/> On your Home Screen</> : 'One place for your chats and tabs'}</small>
      </div></header>
      <Show when={!i.installed()}>
        <Show when={i.event()} fallback={apple ?
          <p>In Safari, tap <Share size={16}/> <b>Share</b>, then <b>Add to Home Screen</b>. Turn on <b>Open as Web App</b> if shown, then tap <b>Add</b>.</p> :
          <p>Choose <b>Install app</b> or <b>Add to Home screen</b> in your browser’s menu.</p>}>
          <button class="primary" onClick={() => void i.install()}><Download size={18}/>Install Feather</button>
        </Show>
        <Show when={i.err()}><p>{i.err()}</p></Show>
      </Show>
    </article>
    <h2 class="section-label">Library</h2>
    <button class="menu-line" onClick={props.archive}><Archive/><span>Archived chats</span><ChevronRight size={17}/></button>
    <Show when={hasEarlierApp()}>
      <a class="menu-line" href="/legacy/"><History/><span>Earlier chat history</span><ChevronRight size={17}/></a>
    </Show>
    <h2 class="section-label">Full layout</h2>
    <a class="menu-line" href={desktopUrl('wiki')}><LibraryBig/><span>Wiki</span><ArrowUpRight size={16}/></a>
    <a class="menu-line" href={desktopUrl()}><Monitor/><span>All tools</span><ArrowUpRight size={16}/></a>
    <p class="caption">Chat history and pins are shared. Your open tabs and drafts stay in this browser or installed app. You need a connection to load chats and send messages.</p>
  </section>
}
