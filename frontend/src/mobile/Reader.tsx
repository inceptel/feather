import { ReviewVideo } from '../live/ReviewVideo'
import { createSignal, ErrorBoundary, lazy, Match, onCleanup, Show, Suspense, Switch } from 'solid-js'
import { ChevronLeft, Download, ExternalLink, FileDown, Link, MessagesSquare, RefreshCw, Share, X } from 'lucide-solid'
import { deliverFile, fetchLocalFile, isIosTouchDevice } from '../lib/fileTransfer'
import { fileUrl, fileKind } from '../lib/path'
import { createFileFullscreen, FullscreenButton } from '../components/FileFullscreen'
import { Document, type ReaderProps } from './Document'
import { Empty, Round } from './controls'
import { shareUrl, fileName, type Child } from './workspace'
import { titleFor } from './library'
import { preservePosition } from './preservePosition'
import type { Desk, Directory } from './state'

const Pdf = lazy(() => import('./Pdf'))
const binary = /\.(?:zip|tar|gz|7z|rar|docx?|pptx?|xlsx?|ot[tds]|bin|heic|epub|sqlite3?|db|pages|key|dmg|exe|iso|psd|ai|wavpack|mid|woff2?|ttf)$/i

function Body(props: ReaderProps & { chatId:string; linked: () => void; onSave: () => void; saving: boolean; readyToTap: boolean }) {
  const tab = props.tab
  const kind = fileKind(tab.target)
  const src = fileUrl(tab.target)
  const [failed, setFailed] = createSignal(false)
  const [scale, setScale] = createSignal(false)
  let last = 0
  let media: HTMLMediaElement | undefined
  function restore(e: Event) {
    media = e.currentTarget as HTMLMediaElement
    if (tab.position && tab.position < media.duration - 1) media.currentTime = tab.position
  }
  function save() {
    if (!media || !media.readyState) return
    last = Date.now()
    props.save(media.ended ? 0 : media.currentTime)
  }
  if (kind === 'video' || kind === 'audio') {
    preservePosition(save)
    onCleanup(() => media?.pause())
  }
  const mediaProps = {
    onLoadedMetadata: restore, onTimeUpdate: () => { if (Date.now() - last > 4000) save() },
    onPause: save, onSeeked: save, onError: () => setFailed(true),
  }

  return <Switch fallback={<Document {...props}/>}>
    <Match when={tab.kind === 'chat'}>
      <Empty icon={<MessagesSquare/>} title={tab.title}>
        Find this link again under Open files in the chat menu.
        <button class="primary" onClick={props.linked}>Open linked chat</button>
      </Empty>
    </Match>
    <Match when={tab.kind === 'web'}>
      <div class="external-bar">
        <span>{new URL(tab.target).hostname}</span>
        <a href={tab.target} target="_blank" rel="noopener noreferrer">Open in browser <ExternalLink size={16}/></a>
      </div>
      <iframe title={tab.title} class="reading-frame" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" src={tab.target}/>
    </Match>
    <Match when={failed() || binary.test(tab.target)}>
      <Empty title={failed() ? 'Preview unavailable' : fileName(tab.target)} icon={<FileDown/>}>
        <button type="button" class="primary" disabled={props.saving} onClick={props.onSave}>
          {props.saving ? 'Preparing…' : props.readyToTap ? 'Tap to save' : isIosTouchDevice() ? 'Save / Share file' : 'Download original'}
        </button>
      </Empty>
    </Match>
    <Match when={kind === 'pdf'}>
      <Pdf path={tab.target} initial={tab.position || Number(tab.fragment?.match(/page=(\d+)/)?.[1]) || 1} save={props.save} open={props.open} />
    </Match>
    <Match when={kind === 'video'}>
      <ReviewVideo path={tab.target} sessionId={props.chatId} restore={restore} save={save}
        progress={mediaProps.onTimeUpdate} failed={mediaProps.onError}/>
    </Match>
    <Match when={kind === 'audio'}>
      <div class="media-view"><audio controls src={src} preload="metadata" {...mediaProps}/></div>
    </Match>
    <Match when={kind === 'image'}>
      <div class="media-view" classList={{ enlarged: scale() }}>
        <button aria-label={scale() ? 'Fit image' : 'Enlarge image'} onClick={() => setScale(v => !v)}>
          <img src={src} alt={tab.title} onError={() => setFailed(true)}/>
        </button>
      </div>
    </Match>
  </Switch>
}

export function Reader(props: {
  desk: Desk; directory: Directory; chatId: string; tab: Child
  notify: (text: string) => void; download?: (path: string) => void
}) {
  const { desk, chatId, tab } = props
  let reader!: HTMLElement
  let cachedFile: File | null = null
  const ios = isIosTouchDevice()
  const view = createFileFullscreen(() => reader)
  // A report or external page can contain its own film or document.
  const expandable = tab.kind === 'web' ||
    (tab.kind === 'file' && ['video', 'pdf', 'html'].includes(fileKind(tab.target)))
  const [revision, setRevision] = createSignal(1)
  const [saving, setSaving] = createSignal(false)
  const [readyToTap, setReadyToTap] = createSignal(false)
  const parent = () => desk.group()?.tabs.find(t => t.id === tab.parent)
  const name = () => titleFor(props.directory.get(chatId))
  const back = () => parent() ? desk.selectTab(chatId, parent()!.id) : desk.chat(chatId)
  const save = (n: number) => desk.savePosition(chatId, tab.id, n)
  const url = shareUrl(tab)

  async function transfer(preferShare: boolean) {
    if (tab.kind !== 'file' || saving()) return
    try {
      let file = cachedFile
      if (!file) {
        setSaving(true)
        file = await fetchLocalFile(tab.target, fileName(tab.target))
        cachedFile = file
        setSaving(false)
      }
      const outcome = await deliverFile(file, { preferShare })
      if (outcome === 'needs-tap') {
        setReadyToTap(true)
        props.notify('File ready — tap Save again')
      } else {
        setReadyToTap(false)
      }
    } catch (e) {
      setSaving(false)
      console.warn('[reader] file transfer failed', e)
      props.notify('Couldn’t save this file right now.')
    }
  }

  async function share() {
    if (tab.kind === 'file' && typeof navigator.share === 'function') {
      await transfer(true)
      return
    }
    try {
      if (navigator.share) await navigator.share({ title: tab.title, url })
      else { await navigator.clipboard.writeText(url); props.notify('Link copied') }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') { console.warn('[reader] share failed', e); props.notify('Can’t share this link right now.') }
    }
  }

  return <section class="reader" ref={reader} classList={view.classes()}>
    <header class="reader-top viewer-bar">
      <button class="crumb" onClick={back} aria-label={'Back to ' + (parent()?.title || name())}>
        <ChevronLeft size={22}/><span><small>{parent()?.title || name()}</small><strong>{tab.title}</strong></span>
      </button>
      <Show when={expandable}><FullscreenButton view={view}/></Show>
      <Round label="Close tab" press={() => desk.close(chatId, tab.id)}><X size={20}/></Round>
    </header>
    <div class="reading-area">
      <Show keyed when={revision()}>{_version => (
        <ErrorBoundary fallback={<Empty title="Can’t show this preview">Reload the tab or open the original.</Empty>}>
          <Suspense fallback={<p class="caption">Opening…</p>}>
            <Body chatId={chatId} tab={desk.child() || tab} save={save} open={r => desk.show(chatId, r, tab.id)}
              download={props.download} onSave={() => void transfer(false)} saving={saving()} readyToTap={readyToTap()}
              linked={() => {
                if (props.directory.get(tab.target)) desk.chat(tab.target)
                else location.assign(url)
              }}/>
          </Suspense>
        </ErrorBoundary>
      )}</Show>
    </div>
    <footer class="reader-actions">
      <Round label="Reload tab" press={() => { cachedFile = null; setReadyToTap(false); setRevision(n => n+1) }}><RefreshCw size={18}/></Round>
      <Show when={tab.kind === 'file'}>
        <button type="button" aria-label={ios ? 'Save file' : 'Download file'} disabled={saving()} onClick={() => void transfer(false)}>
          <Download size={18}/>{saving() ? 'Preparing…' : readyToTap() ? 'Tap to save' : ios ? 'Save' : 'Download'}
        </button>
        <a aria-label="Open in browser" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={18}/></a>
      </Show>
      <Round label={typeof navigator.share === 'function' ? (tab.kind === 'file' ? 'Share file' : 'Share link') : 'Copy link'} press={() => void share()}>
        {typeof navigator.share === 'function' ? <Share size={18}/> : <Link size={18}/>}
      </Round>
    </footer>
  </section>
}
