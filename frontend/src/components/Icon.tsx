import { createEffect, on, type Component } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import {
  AlarmClock, Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Bot, Brain, CalendarClock, CalendarDays, CalendarRange, Camera,
  ChartNoAxesColumn, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleCheck, CircleDot, CircleStop, CircleX, Clock, Cloud,
  CodeXml, Coffee, CornerDownLeft, Download, Ellipsis, FileDiff, FileText, Files, FoldVertical, Folder, GalleryHorizontal, Globe, Image, Inbox,
  Keyboard, LayoutGrid, LibraryBig, ListChecks, LoaderCircle, Maximize2, MessageSquareText, Minus, Moon, PanelTop, Paperclip, PencilLine, Pin,
  PinOff, Plus, RefreshCw, Repeat, Satellite, Search, Settings, Smartphone, SquareTerminal, Sun, TextSearch, Trash2, TreePalm, Type, Undo2, Wrench, X,
  type LucideProps,
} from 'lucide-solid'

// One line-drawn set for the whole interface. Named, so plain modules can refer to an icon.
const icons = {
  'alarm': AlarmClock, 'archive': Archive, 'down': ArrowDown, 'left': ArrowLeft, 'right': ArrowRight, 'up': ArrowUp, 'open': ArrowUpRight, 'agent': Bot, 'brain': Brain,
  'jobs': CalendarClock, 'calendar': CalendarDays, 'month': CalendarRange, 'camera': Camera, 'usage': ChartNoAxesColumn, 'check': Check,
  'check-all': CheckCheck, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight, 'circle': Circle,
  'done': CircleCheck, 'progress': CircleDot, 'failed': CircleX, 'clock': Clock, 'cloud': Cloud, 'code': CodeXml, 'coffee': Coffee,
  'enter': CornerDownLeft, 'download': Download, 'more': Ellipsis, 'diff': FileDiff, 'file': FileText, 'files': Files, 'folder': Folder,
  'compact': FoldVertical, 'carousel': GalleryHorizontal, 'web': Globe, 'image': Image, 'inbox': Inbox, 'grid': LayoutGrid, 'wiki': LibraryBig,
  'steps': ListChecks, 'loading': LoaderCircle, 'expand': Maximize2, 'message': MessageSquareText, 'minus': Minus, 'moon': Moon,
  'attach': Paperclip, 'page': PanelTop, 'pencil': PencilLine, 'pin': Pin, 'unpin': PinOff, 'plus': Plus, 'refresh': RefreshCw, 'repeat': Repeat,
  'search': Search, 'settings': Settings, 'phone': Smartphone, 'stop': CircleStop, 'terminal': SquareTerminal, 'sun': Sun, 'grep': TextSearch,
  'trash': Trash2, 'beach': TreePalm, 'font': Type, 'tool': Wrench, 'undo': Undo2, 'close': X, 'sidecar': Satellite, 'keyboard': Keyboard,
} satisfies Record<string, Component<LucideProps>>

export type IconName = keyof typeof icons

export function Icon(props: { name: IconName; size?: number; class?: string; label?: string }) {
  return <Dynamic component={icons[props.name]} size={props.size ?? 16} class={props.class}
    aria-hidden={props.label ? undefined : 'true'} aria-label={props.label}/>
}

/** Every "how many" marker shares one look. The number pops when it changes. */
export function Count(props: { n: number; class?: string; max?: number }) {
  let mark!: HTMLSpanElement
  createEffect(on(() => props.n, () => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) mark.animate([{ scale: 1 }, { scale: 1.35 }, { scale: 1 }], { duration: 380, easing: 'cubic-bezier(.3,1.5,.5,1)' })
  }, { defer: true }))
  return <span ref={mark} class={'count ' + (props.class || '')}>{props.n > (props.max ?? 99) ? `${props.max ?? 99}+` : props.n}</span>
}
