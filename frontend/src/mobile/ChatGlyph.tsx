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
import { agentName, titleFor } from './library'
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

export function IconPicker(props: {
  id: string; directory: Directory; dismiss: () => void; notify: (message: string) => void
}) {
  const { directory, id } = props
  const { icons } = directory
  const s = () => directory.get(id)
  const title = () => titleFor(s())
  const [failed,setFailed] = createSignal(false)
  function pick(icon?: ChatIcon) {
    try { icons.select(id,icon) }
    catch (e) {
      console.warn('[icons] preference could not be saved',e)
      setFailed(true)
      return
    }
    props.dismiss()
    props.notify(icon ? 'Chat icon updated' : 'Automatic icon restored')
  }
  return <Sheet title="Change icon" dismiss={props.dismiss}>
    <div class={'icon-picker ' + agentTint(s()?.agent)}>
      <div class="icon-current">
        <ChatGlyph icon={icons.icon(id,title())} agent={s()?.agent}/>
        <div><strong>{title()}</strong><small>{agentName(s()?.agent || '')} · On this device</small></div>
      </div>
      <Show when={failed()}><p role="alert" class="rose">Couldn’t save. Check the storage available to Feather.</p></Show>
      <button class="auto-icon" aria-pressed={!icons.custom(id)} onClick={() => pick()}>
        <Dynamic component={artwork[icons.automatic(id,title())]}/>
        <span>Automatic</span><Show when={!icons.custom(id)}><Check size={18}/></Show>
      </button>
      <div class="icon-scroll scroll">
        <For each={Object.entries(iconGroups)}>{([group, choices]) =>
          <section aria-label={group}>
            <h3 class="section-label">{group}</h3>
            <div class="icon-grid">
              <For each={choices}>{key =>
                <button aria-pressed={icons.custom(id) === key} aria-label={label(key)} title={label(key)} onClick={() => pick(key)}>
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
