import { createEffect, on, type Component } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import {
  AlarmClock, Archive, ArchiveRestore, ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, ArrowUpRight, Bot, BookOpen, Brain, Briefcase,
  BrushCleaning, CalendarClock, CalendarDays, CalendarRange, Camera, ChartNoAxesColumn, Check, CheckCheck, ChevronDown, ChevronLeft,
  ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleStop, CircleX, Clapperboard, ClipboardPaste, Clock, Cloud, CodeXml, Coffee, CornerDownLeft, Download, Ellipsis,
  Eye, EyeOff, FileDiff, FileText, Files, Folder, FoldVertical, GalleryHorizontal, Globe, Heart, House, Image, Inbox, Layers, LayoutGrid, LibraryBig,
  List, ListChecks, LoaderCircle, Mail, Maximize2, MessageSquareText, Mic, Minimize2, Minus, Moon, Newspaper, Paperclip, PanelTop, PencilLine, Pin, PinOff, Plane,
  Plus, Receipt, RefreshCw, Repeat, Search, Settings, ShoppingCart, Smartphone, Sparkles, SquarePen, SquareTerminal, Star, Sun, Sunrise, Tag, TextSearch,
  Trash2, TreePalm, Type, Undo2, Users, Volume2, VolumeX, Wrench, X, Zap, Satellite, Megaphone, RotateCw, Keyboard, type LucideProps,
} from 'lucide-solid'

// One line-drawn set for the whole interface. Named, so plain modules can refer to an icon.
const icons = {
  'alarm': AlarmClock, 'archive': Archive, 'restore': ArchiveRestore, 'down': ArrowDown, 'left': ArrowLeft, 'swap': ArrowLeftRight, 'right': ArrowRight,
  'up': ArrowUp, 'open': ArrowUpRight, 'agent': Bot, 'read': BookOpen, 'brain': Brain, 'work': Briefcase, 'sweep': BrushCleaning,
  'jobs': CalendarClock, 'calendar': CalendarDays, 'month': CalendarRange, 'camera': Camera, 'usage': ChartNoAxesColumn, 'check': Check,
  'check-all': CheckCheck, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight, 'circle': Circle,
  'alert': CircleAlert, 'done': CircleCheck, 'progress': CircleDot, 'failed': CircleX, 'watch': Clapperboard, 'paste': ClipboardPaste, 'clock': Clock,
  'cloud': Cloud, 'code': CodeXml, 'coffee': Coffee, 'enter': CornerDownLeft, 'download': Download, 'more': Ellipsis, 'eye': Eye, 'eye-off': EyeOff,
  'diff': FileDiff, 'file': FileText, 'files': Files, 'folder': Folder, 'compact': FoldVertical, 'carousel': GalleryHorizontal, 'web': Globe,
  'heart': Heart, 'home': House, 'image': Image, 'inbox': Inbox, 'layers': Layers, 'grid': LayoutGrid, 'wiki': LibraryBig, 'list': List, 'steps': ListChecks,
  'loading': LoaderCircle, 'mail': Mail, 'expand': Maximize2, 'message': MessageSquareText, 'mic': Mic, 'collapse': Minimize2, 'minus': Minus,
  'moon': Moon, 'brief': Newspaper, 'attach': Paperclip, 'page': PanelTop, 'pencil': PencilLine, 'pin': Pin, 'unpin': PinOff, 'travel': Plane, 'plus': Plus,
  'receipt': Receipt, 'refresh': RefreshCw, 'repeat': Repeat, 'search': Search, 'settings': Settings, 'cart': ShoppingCart, 'phone': Smartphone,
  'sparkles': Sparkles, 'stop': CircleStop, 'compose': SquarePen, 'terminal': SquareTerminal, 'star': Star, 'sun': Sun, 'sunrise': Sunrise, 'tag': Tag,
  'grep': TextSearch, 'trash': Trash2, 'beach': TreePalm, 'font': Type, 'undo': Undo2, 'people': Users, 'sound': Volume2, 'muted': VolumeX,
  'tool': Wrench, 'close': X, 'zap': Zap, 'sidecar': Satellite, 'news': Megaphone, 'spin': RotateCw, 'keyboard': Keyboard,
} satisfies Record<string, Component<LucideProps>>

export type IconName = keyof typeof icons

export function Icon(props: { name: string; size?: number; class?: string; label?: string }) {
  return <Dynamic component={icons[props.name as IconName] || Wrench} size={props.size ?? 16} class={props.class}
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
