import { type JSX, type Component, Show, onMount, onCleanup } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import {
  AudioLines, BookOpen, FileDown, FileText, Globe2, Image, MessagesSquare,
  Presentation, Sheet as SheetIcon, Video, X, type LucideProps,
} from 'lucide-solid'
import { fileKind } from '../lib/path'
import { glide } from '../lib/glide'
import { fileName, type Resource } from './workspace'
import { Count } from '../components/Icon'

export function Round(props: { label: string; press: () => void; children: JSX.Element; style?: string; disabled?: boolean }) {
  return <button type="button" class={'round ' + (props.style || '')} aria-label={props.label}
    title={props.label} disabled={props.disabled} onClick={props.press}>{props.children}</button>
}

export function DockItem(props: { label: string; children: JSX.Element; press: () => void; active: boolean; count?: number }) {
  return <button aria-label={props.label} aria-current={props.active ? 'page' : undefined} onClick={props.press}>
    <span>{props.children}<Show when={props.count}><Count n={props.count!} class="count-hot"/></Show></span>
    {props.label}
  </button>
}

const LEAVE_MS = 200, DRAG_AWAY = 90

export function Sheet(props: { title: string; dismiss: () => void; children: JSX.Element; hold?: boolean; class?: string }) {
  let dialog!: HTMLDialogElement
  let timer: ReturnType<typeof setTimeout> | undefined
  let from: number | null = null, moved = 0
  onMount(() => {
    const focused = document.activeElement as HTMLElement | null
    dialog.showModal()
    onCleanup(() => { clearTimeout(timer); dialog.close(); if (focused?.isConnected) focused.focus({ preventScroll: true }) })
  })
  function cancel() {
    if (props.hold || timer) return
    dialog.inert = true
    dialog.classList.add('leaving')
    timer = setTimeout(props.dismiss, LEAVE_MS)
  }
  // The top of the sheet follows a finger. Let go low enough and it leaves, otherwise it springs back.
  function grab(e: PointerEvent) {
    if (props.hold || timer || (e.target as Element).closest('button')) return
    from = e.clientY; moved = 0
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dialog.classList.add('held')
  }
  function drag(e: PointerEvent) {
    if (from === null) return
    moved = Math.max(0, e.clientY - from)
    dialog.style.setProperty('--drag', moved + 'px')
  }
  function release() {
    if (from === null) return
    from = null
    dialog.classList.remove('held')
    if (moved > DRAG_AWAY) cancel()
    else dialog.style.setProperty('--drag', '0px')
  }
  return <dialog class={'sheet ' + (props.class || '')} ref={dialog} aria-label={props.title}
    onClick={e => { if (e.target === dialog) cancel() }}
    onCancel={e => { e.preventDefault(); cancel() }}>
    <div class="sheet-inner">
      <div class="sheet-grab" onPointerDown={grab} onPointerMove={drag} onPointerUp={release} onPointerCancel={release}>
        <div class="sheet-handle" />
        <header><h2>{props.title}</h2><Round label="Close menu" press={cancel} disabled={props.hold}><X /></Round></header>
      </div>
      {props.children}
    </div>
  </dialog>
}

/** The bottom bar. Its highlight slides to whichever place is open. */
export function Dock(props: { label: string; children: JSX.Element }) {
  let nav!: HTMLElement
  glide(() => nav, 'button[aria-current] > span')
  return <nav class="phone-dock" aria-label={props.label} ref={nav}>{props.children}</nav>
}

export function Empty(props: { children?: JSX.Element; title: string; icon?: JSX.Element }) {
  return <div class="nothing">{props.icon}<strong>{props.title}</strong>{props.children}</div>
}

export function Warning(props: { text: string; retry: () => void; login?: boolean }) {
  return <div class="mobile-warning" role="status">{props.text}<button onClick={props.retry}>Retry</button>
    <Show when={props.login}><button onClick={() => location.reload()}>Sign in</button></Show>
  </div>
}

type Icon = Component<LucideProps>

function fileIcon(r: Resource): [Icon, string] {
  if (r.kind === 'web') return [Globe2,'sky']
  if (r.kind === 'chat') return [MessagesSquare,'mint']
  if (/\.(xlsx?|csv|tsv)$/i.test(r.target)) return [SheetIcon,'mint']
  if (/\.(pptx?|key)$/i.test(r.target)) return [Presentation,'sand']
  if (/\.(zip|gz|7z)$/i.test(r.target)) return [FileDown,'sand']
  switch (fileKind(r.target)) {
    case 'html': return [Globe2,'sky']
    case 'video': return [Video,'lilac']
    case 'audio': return [AudioLines,'lilac']
    case 'image': return [Image,'sand']
    case 'pdf': return [FileText,'rose']
    case 'md': return [BookOpen,'mint']
    default: return [FileText,'sky']
  }
}
export function FileGlyph(props: { resource: Resource }) {
  return <span aria-hidden="true" class={'file-badge ' + fileIcon(props.resource)[1]}>
    <Dynamic component={fileIcon(props.resource)[0]} />
  </span>
}
export function fileInfo(r: Resource) {
  if (r.kind === 'web') return new URL(r.target).hostname.replace(/^www\./,'')
  if (r.kind === 'chat') return 'Linked conversation'
  const name = fileName(r.target)
  if (name !== r.title) return name
  const ext = name.includes('.') ? name.split('.').pop() : ''
  return ext && ext.length < 8 ? ext.toUpperCase() + ' file' : 'File'
}
