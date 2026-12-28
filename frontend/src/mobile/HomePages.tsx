import { createSignal, Show, onCleanup, onMount } from 'solid-js'
import { Archive, ArrowUpRight, Bell, Bug, CalendarClock, ChartNoAxesColumn, ChevronRight, CircleCheck, Download, FolderOpen, History,
  LibraryBig, Mic, Monitor, Newspaper, RefreshCw, Share, SquareTerminal, Type } from 'lucide-solid'
import { desktopUrl, hasEarlierApp, hasToday } from '../lib/navigation'
import { FontPicker } from '../components/FontPicker'
import { fontName } from '../lib/fonts'
import { FeatherMark } from '../components/FeatherMark'
import { Round, Sheet } from './controls'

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

export function More(props: {
  install: ReturnType<typeof installState>; archive: () => void; refresh: () => void; usage: () => void; alerts: () => void; capture: () => void
}) {
  const i = props.install
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const [fonts, setFonts] = createSignal(false)
  const fontLine = () => <button class="menu-line" onClick={() => setFonts(true)}><Type/><span>Font</span><small>{fontName()}</small><ChevronRight size={17}/></button>
  return <section class="scroll more">
    <header class="view-name"><h1>More</h1><Round label="Refresh library" press={props.refresh}><RefreshCw size={19}/></Round></header>
    <Show when={!hasToday() || !i.installed()}>
      <article class="install-card">
        <header><FeatherMark size={46}/><div>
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
    </Show>
    <Show when={hasToday()} fallback={<>
    <h2 class="section-label">Look</h2>
    {fontLine()}
    <h2 class="section-label">Account</h2>
    <button class="menu-line" onClick={props.usage}><ChartNoAxesColumn/><span>Usage and limits</span><ChevronRight size={17}/></button>
    <h2 class="section-label">Library</h2>
    <button class="menu-line" onClick={props.archive}><Archive/><span>Archived chats</span><ChevronRight size={17}/></button>
    <Show when={hasEarlierApp()}>
      <a class="menu-line" href="/legacy/"><History/><span>Earlier chat history</span><ChevronRight size={17}/></a>
    </Show>
    <h2 class="section-label">Full layout</h2>
    <a class="menu-line" href={desktopUrl('wiki')}><LibraryBig/><span>Wiki</span><ArrowUpRight size={16}/></a>
    <a class="menu-line" href={desktopUrl('scheduler')}><CalendarClock/><span>Jobs and ongoing work</span><ArrowUpRight size={16}/></a>
    <a class="menu-line" href={desktopUrl('brief')}><Newspaper/><span>Brief</span><ArrowUpRight size={16}/></a>
    <a class="menu-line" href={desktopUrl('files')}><FolderOpen/><span>Files</span><ArrowUpRight size={16}/></a>
    <a class="menu-line" href={desktopUrl('shell')}><SquareTerminal/><span>Terminal</span><ArrowUpRight size={16}/></a>
    <a class="menu-line" href={desktopUrl()}><Monitor/><span>All tools</span><ArrowUpRight size={16}/></a>
    <p class="caption">Chat history and pins are shared. Your open tabs and drafts stay in this browser or installed app. You need a connection to load chats and send messages.</p>
    </>}>
      <a class="menu-line" href="/friend/"><Mic/><span>Voice call with Friend</span><ArrowUpRight size={16}/></a>
      {fontLine()}
      <button class="menu-line" onClick={props.alerts}><Bell/><span>Phone alerts</span><ChevronRight size={17}/></button>
      <button class="menu-line" onClick={props.usage}><ChartNoAxesColumn/><span>Usage and limits</span><ChevronRight size={17}/></button>
      <button class="menu-line" onClick={props.archive}><Archive/><span>Archived chats</span><ChevronRight size={17}/></button>
      <a class="menu-line" href="/legacy/"><History/><span>Earlier chat history</span><ChevronRight size={17}/></a>
      <a class="menu-line" href={desktopUrl('wiki')}><LibraryBig/><span>Wiki</span><ChevronRight size={17}/></a>
      <a class="menu-line" href={desktopUrl('scheduler')}><CalendarClock/><span>Jobs and ongoing work</span><ChevronRight size={17}/></a>
      <button class="menu-line" onClick={props.capture}><Bug/><span>Report a problem</span><ChevronRight size={17}/></button>
      <a class="menu-line" href={desktopUrl()}><Monitor/><span>Full layout</span><ArrowUpRight size={16}/></a>
    </Show>
    <Show when={fonts()}><Sheet title="Font" class="font-sheet" dismiss={() => setFonts(false)}><FontPicker/></Sheet></Show>
  </section>
}
