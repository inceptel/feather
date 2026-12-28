import { For, Show, createSignal, type Component } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import {
  Check, type LucideProps,
  Clapperboard, Film, Video, Projector, Popcorn, Drama, Trophy,
  Award, Medal, Star, Ticket, Crown, Scissors, WandSparkles,
  Camera, Mic, Music, Headphones, Lightbulb, Feather, BookOpen,
  PencilLine, Newspaper, ScrollText, FileCheck, NotebookPen, PenTool, Bookmark,
  Palette, Image, GraduationCap, Presentation, School, FlaskConical, Microscope,
  Brain, MessagesSquare, Speech, Users, Mail, Send, Phone,
  Scale, Landmark, Gavel, Briefcase, CalendarDays, Clock, ChartColumn,
  TrendingUp, Calculator, Wallet, Coins, Receipt, Terminal, CodeXml,
  Bot, Bug, Cpu, Smartphone, HardDrive, Database, Server,
  Cloud, Keyboard, Wifi, GitBranch, Wrench, KeyRound, Shield,
  Search, Folder, Plane, MapPin, Globe, Tent, Mountain,
  Sailboat, Sun, Moon, Leaf, Flower, Heart, Coffee,
  Compass, Rocket, Gem, Origami, Anchor, ChessKnight,
} from 'lucide-solid'
import { iconGroups, type ChatIcon } from './chatIcons'
import type { Directory } from './state'
import { renameChat } from '../api'
import { titleFor } from './library'
import { Sheet } from './controls'
import './chatIcons.css'

// Keep these imports explicit so the phone never downloads the whole icon library.
const artwork: Record<ChatIcon,Component<LucideProps>> = {
  Clapperboard, Film, Video, Projector, Popcorn, Drama, Trophy,
  Award, Medal, Star, Ticket, Crown, Scissors, WandSparkles,
  Camera, Mic, Music, Headphones, Lightbulb, Feather, BookOpen,
  PencilLine, Newspaper, ScrollText, FileCheck, NotebookPen, PenTool, Bookmark,
  Palette, Image, GraduationCap, Presentation, School, FlaskConical, Microscope,
  Brain, MessagesSquare, Speech, Users, Mail, Send, Phone,
  Scale, Landmark, Gavel, Briefcase, CalendarDays, Clock, ChartColumn,
  TrendingUp, Calculator, Wallet, Coins, Receipt, Terminal, CodeXml,
  Bot, Bug, Cpu, Smartphone, HardDrive, Database, Server,
  Cloud, Keyboard, Wifi, GitBranch, Wrench, KeyRound, Shield,
  Search, Folder, Plane, MapPin, Globe, Tent, Mountain,
  Sailboat, Sun, Moon, Leaf, Flower, Heart, Coffee,
  Compass, Rocket, Gem, Origami, Anchor, ChessKnight,
}

export function agentTint(agent?: string) {
  switch (agent) {
    case 'codex': return 'lilac'
    case 'claude': return 'mint'
    case 'omp': return 'orange'
    case 'agy': return 'gold'
    default: return 'sky'
  }
}

export function ChatGlyph(props: { icon: ChatIcon; agent?: string; live?: boolean; compact?: boolean }) {
  return <span aria-hidden="true" class={(props.compact ? 'chat-symbol ' : 'topic ') + agentTint(props.agent)}>
    <Dynamic component={artwork[props.icon]}/>
    <Show when={props.live}><i /></Show>
  </span>
}

function label(icon: ChatIcon) {
  return icon.replace(/([a-z])([A-Z])/g, (_,a,b) => a + ' ' + b.toLowerCase())
}

export function NameAndIcon(props: {
  id: string; directory: Directory; dismiss: () => void; notify: (message: string) => void
}) {
  const { directory, id } = props
  const { icons } = directory
  const s = () => directory.get(id)
  const original = titleFor(s())
  const [name, setName] = createSignal(original)
  const [picked, pick] = createSignal(icons.custom(id))
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  async function save() {
    const title = name().trim()
    if (busy() || !title) return
    setBusy(true)
    try {
      if (title !== original) {
        await renameChat(id, title)
        const session = s()
        if (session) directory.include({ ...session, title })
        directory.schedule()
      }
      if (picked() !== icons.custom(id)) icons.select(id, picked())
      props.dismiss()
      props.notify('Chat updated')
    } catch (e) {
      console.warn('[chat] could not save name or icon', e)
      setError('Couldn’t save changes. Check the connection and device storage.')
    } finally { setBusy(false) }
  }
  return <Sheet title="Name and icon" dismiss={props.dismiss} hold={busy()}>
    <div class={'icon-picker ' + agentTint(s()?.agent)}>
      <form class="icon-current" onSubmit={e => { e.preventDefault(); void save() }}>
        <input class="mobile-input" aria-label="Chat name" maxLength={100} value={name()}
          onInput={e => setName(e.currentTarget.value)}/>
        <button class="primary" disabled={!name().trim() || busy()}>Save</button>
      </form>
      <Show when={error()}><p role="alert" class="rose">{error()}</p></Show>
      <button class="auto-icon" aria-pressed={!picked()} onClick={() => pick(undefined)}>
        <Dynamic component={artwork[icons.automatic(id,name())]}/>
        <span>Automatic</span><Show when={!picked()}><Check size={18}/></Show>
      </button>
      <div class="icon-scroll scroll">
        <For each={Object.entries(iconGroups)}>{([group, choices]) =>
          <section aria-label={group}>
            <h3 class="section-label">{group}</h3>
            <div class="icon-grid">
              <For each={choices}>{key =>
                <button aria-pressed={picked() === key} aria-label={label(key)} title={label(key)} onClick={() => pick(key)}>
                  <Dynamic component={artwork[key]}/>
                </button>
              }</For>
            </div>
          </section>
        }</For>
      </div>
    </div>
  </Sheet>
}
