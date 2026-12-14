import { type JSX, type Component, Show, onMount, onCleanup } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import {
  AudioLines, BookOpen, FileDown, FileText, Globe2, Image, MessagesSquare,
  Presentation, Sheet as SheetIcon, Video, X, type LucideProps,
} from 'lucide-solid'
import { fileKind } from '../lib/path'
import { fileName, type Resource } from './workspace'

export function Round(props: { label: string; press: () => void; children: JSX.Element; style?: string; disabled?: boolean }) {
  return <button type="button" class={'round ' + (props.style || '')} aria-label={props.label}
    title={props.label} disabled={props.disabled} onClick={props.press}>{props.children}</button>
}

export function DockItem(props: { label: string; children: JSX.Element; press: () => void; active: boolean; count?: number }) {
  return <button aria-label={props.label} aria-current={props.active ? 'page' : undefined} onClick={props.press}>
    <span>{props.children}<Show when={props.count}><b>{props.count! > 99 ? '99+' : props.count}</b></Show></span>
    {props.label}
  </button>
}

export function Sheet(props: { title: string; dismiss: () => void; children: JSX.Element; hold?: boolean }) {
  let dialog!: HTMLDialogElement
  onMount(() => {
    const focused = document.activeElement as HTMLElement | null
    dialog.showModal()
    onCleanup(() => { dialog.close(); if (focused?.isConnected) focused.focus({ preventScroll: true }) })
  })
  const cancel = () => { if (!props.hold) props.dismiss() }
  return <dialog class="sheet" ref={dialog} aria-label={props.title}
    onClick={e => { if (e.target === dialog) cancel() }}
    onCancel={e => { e.preventDefault(); cancel() }}>
    <div class="sheet-inner">
      <div class="sheet-handle" />
      <header><h2>{props.title}</h2><Round label="Close menu" press={cancel} disabled={props.hold}><X /></Round></header>
      {props.children}
    </div>
  </dialog>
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
