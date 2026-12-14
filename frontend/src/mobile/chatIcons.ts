import { genericTitle, INITIAL_PAGE_SIZE, relevant } from './library.ts'
import type { SessionItem } from '../api'

// The picker and the automatic rules share one vocabulary.
export const iconGroups = {
  'Film & sound': [
    'Clapperboard','Film','Video','Projector','Popcorn','Drama',
    'Trophy','Award','Medal','Star','Ticket','Crown',
    'Scissors','WandSparkles','Camera','Mic','Music','Headphones',
  ],
  'Ideas & writing': [
    'Lightbulb','Feather','BookOpen','PencilLine','Newspaper','ScrollText',
    'FileCheck','NotebookPen','PenTool','Bookmark','Palette','Image',
    'GraduationCap','Presentation','School','FlaskConical','Microscope','Brain',
  ],
  'Work & people': [
    'MessagesSquare','Speech','Users','Mail','Send','Phone',
    'Scale','Landmark','Gavel','Briefcase','CalendarDays','Clock',
    'ChartColumn','TrendingUp','Calculator','Wallet','Coins','Receipt',
  ],
  'Tools & technology': [
    'Terminal','CodeXml','Bot','Bug','Cpu','Smartphone',
    'HardDrive','Database','Server','Cloud','Keyboard','Wifi',
    'GitBranch','Wrench','KeyRound','Shield','Search','Folder',
  ],
  'Places & symbols': [
    'Plane','MapPin','Globe','Tent','Mountain','Sailboat',
    'Sun','Moon','Leaf','Flower','Heart','Coffee',
    'Compass','Rocket','Gem','Origami','Anchor','ChessKnight',
  ],
} as const
export type ChatIcon = (typeof iconGroups)[keyof typeof iconGroups][number]
const names = new Set<string>(Object.values(iconGroups).flat())
export const isChatIcon = (value: unknown): value is ChatIcon => typeof value === 'string' && names.has(value)

// More specific cues should win over words like "film", "article" or "AI".
// Match whole words in titles only. Never fetch transcripts to pick an icon.
const rules: [string, ...ChatIcon[]][] = [
  ['oscar academy', 'Trophy', 'Crown', 'Star', 'Award'],
  ['laurel', 'Award', 'Medal', 'Ticket'],
  ['award prize contest', 'Medal', 'Trophy', 'Crown'],
  ['star', 'Star', 'Crown', 'Award'],
  ['festival submission filmfreeway', 'Ticket', 'Projector', 'Popcorn', 'Film', 'Award', 'Star', 'CalendarDays'],
  ['feather', 'Feather', 'Terminal', 'Smartphone', 'CodeXml', 'MessagesSquare', 'Wrench'],
  ['debate discussion interview', 'Speech', 'MessagesSquare', 'Mic'],
  ['foia government federal', 'Landmark', 'Scale', 'ScrollText'],
  ['legal law lawsuit complaint court contract litigation jurisprudence', 'Scale', 'Gavel', 'Landmark'],
  ['income tax taxes w2 salary', 'Calculator', 'Receipt', 'Wallet'],
  ['money payment budget cost bank banking expense bill', 'Wallet', 'Coins', 'Receipt', 'Calculator'],
  ['wedding prayer', 'Heart', 'Flower', 'Users'],
  ['travel trip vacation flight hotel', 'Plane', 'MapPin', 'Globe', 'Sailboat'],
  ['blackboard class classes classroom school college university universities', 'School', 'GraduationCap', 'NotebookPen'],
  ['slide presentation lecture talk', 'Presentation', 'Mic', 'GraduationCap'],
  ['student studies study exam teach teaching learn learning course grade grading education', 'GraduationCap', 'School', 'BookOpen'],
  ['career job internship resume hiring business', 'Briefcase', 'Users', 'Mail'],
  ['journal paper jfm abstract', 'FileCheck', 'ScrollText', 'Microscope', 'NotebookPen'],
  ['book novel chapter manuscript literature reading', 'BookOpen', 'Bookmark', 'NotebookPen', 'ScrollText'],
  ['research science scientific experiment analysis evidence', 'Microscope', 'FlaskConical', 'Search', 'ChartColumn'],
  ['forbes report press news article blog column', 'Newspaper', 'PenTool', 'PencilLine'],
  ['idea brainstorm brainstorming inspiration', 'Lightbulb', 'Brain', 'WandSparkles'],
  ['script screenplay stories story dialogue storyboard', 'ScrollText', 'NotebookPen', 'PencilLine', 'BookOpen'],
  ['comedy comedies microcomedy microcomedies theatre theater actor acting performance', 'Drama', 'Popcorn', 'Mic'],
  ['trailer cut montage footage editing', 'Scissors', 'Film', 'Projector', 'Video'],
  ['animation animated animate vfx', 'WandSparkles', 'Origami', 'Film'],
  ['photo photography photograph picture portrait', 'Camera', 'Image', 'Palette'],
  ['image pic design designer logo art poster illustration', 'Palette', 'Image', 'PenTool', 'Camera'],
  ['audio sound music song soundtrack voice voiceover podcast piano', 'Music', 'Headphones', 'Mic'],
  ['video recording youtube streaming', 'Video', 'Projector', 'Film', 'Clapperboard'],
  ['film movie cinema cinematic cinematography director', 'Clapperboard', 'Film', 'Projector', 'Popcorn', 'Video', 'Ticket', 'Drama', 'Scissors'],
  ['stock market portfolio investing investment price trading finance financial crypto bittensor', 'TrendingUp', 'Coins', 'ChartColumn', 'Wallet'],
  ['data chart stats statistic results metrics usage spreadsheet', 'ChartColumn', 'TrendingUp', 'Calculator', 'Database'],
  ['disk storage drive backup cleanup', 'HardDrive', 'Database', 'Cloud', 'Folder'],
  ['git github branch branches merge upstream commit', 'GitBranch', 'CodeXml', 'Terminal'],
  ['keyboard keys typing', 'Keyboard', 'Terminal', 'Smartphone'],
  ['mobile iphone android phone pwa', 'Smartphone', 'Phone', 'Wifi'],
  ['terminal shell cli codex claude omp agy', 'Terminal', 'CodeXml', 'Bot', 'Keyboard'],
  ['password login access authentication security privacy', 'KeyRound', 'Shield', 'Server'],
  ['server deploy deployment domain website hosting network cloud wifi', 'Server', 'Globe', 'Cloud', 'Wifi'],
  ['bug crash crashes error fix fixes fixing repair', 'Bug', 'Wrench', 'Search'],
  ['code coding program programming app tool software build building python wiki', 'CodeXml', 'Terminal', 'Cpu', 'Wrench'],
  ['write writing review edit revision draft translate translation', 'PencilLine', 'PenTool', 'FileCheck', 'NotebookPen'],
  ['telegram sms whatsapp', 'Send', 'Phone', 'MessagesSquare'],
  ['email mail message letter inbox outreach', 'Mail', 'MessagesSquare', 'Send'],
  ['date schedule scheduling calendar deadline reminder meeting', 'CalendarDays', 'Clock', 'Users'],
  ['ai llm model gpt agent bot', 'Bot', 'Brain', 'Cpu', 'Rocket'],
  ['plan planning strategy roadmap', 'Compass', 'MapPin', 'CalendarDays'],
  ['find search verification verify audit', 'Search', 'FileCheck', 'Shield'],
  ['family people', 'Users', 'Heart', 'Flower'],
  ['chess', 'ChessKnight', 'Crown'],
  ['ocean sea sailing', 'Sailboat', 'Anchor'],
  ['coffee', 'Coffee', 'Leaf'],
]

const keywords = new Map<string, number>()
for (const [rank,[terms]] of rules.entries()) {
  for (const word of terms.split(' ')) keywords.set(word,rank)
}

function symbols(id: string): ChatIcon[] {
  const options = iconGroups['Places & symbols']
  let hash = 0
  for (const c of id) hash = Math.imul(hash, 31) + c.charCodeAt(0) | 0
  const start = (hash >>> 0) % options.length
  return [...options.slice(start), ...options.slice(0, start)]
}

export function candidates(id: string, title: string) {
  if (genericTitle(title)) return symbols(id)
  const text = title.toLowerCase().replace(/\bdata \d{3,}\b/g,'class').replace(/\bw[- ]2\b/g,'w2')
  const matches = new Set<number>()
  for (const word of text.match(/[\p{L}\p{N}]+/gu) || []) {
    const rank = keywords.get(word) ?? (word.endsWith('s') ? keywords.get(word.slice(0,-1)) : undefined)
    if (rank !== undefined) matches.add(rank)
  }
  if (!matches.size) return symbols(id)
  const choices = new Set<ChatIcon>()
  const alternates: ChatIcon[] = []
  for (const rank of [...matches].sort((a,b) => a-b)) {
    const [, primary, ...others] = rules[rank]
    choices.add(primary)
    alternates.push(...others)
  }
  for (const icon of alternates) choices.add(icon)
  return [...choices]
}

type Icons = ReadonlyMap<string, ChatIcon>

// Allocate against the full directory once, never against a filtered view.
// Remember choices by chat and primary cue so sorting or opening a new chat
// can't shuffle familiar icons. A retitle to a new topic gets a fresh choice.
export function arrangeIcons(sessions: SessionItem[], saved: Icons, picked: Icons) {
  const rows = sessions.map(s => {
    const choices = candidates(s.id,s.title)
    const key = s.id + '/' + choices[0]
    const prior = saved.get(key)
    const keep = prior && choices.includes(prior) ? prior : undefined
    return { id:s.id, key, choices, keep, secondary:s.archived || !relevant(s) }
  })
  // Give the chats on the landing screen first pick, in directory order.
  rows.sort((a,b) => Number(a.secondary) - Number(b.secondary))
  const automatic = new Map<string,ChatIcon>()
  const cache = new Map<string,ChatIcon>()
  // Also look ahead to existing choices when a new chat arrives at the top.
  const ahead = new Map<ChatIcon,number[]>()
  const behind = new Map<ChatIcon,number>()
  for (let i=rows.length-1;i>=0;i--) {
    const icon = picked.get(rows[i].id) || rows[i].keep
    if (!icon) continue
    if (!ahead.has(icon)) ahead.set(icon,[])
    ahead.get(icon)!.push(i)
  }
  for (const [i,row] of rows.entries()) {
    const current = picked.get(row.id) || row.keep
    if (current) ahead.get(current)?.pop()
    let choice = row.keep
    if (!choice) {
      // When all the relevant shapes are in use, reuse the most distant one.
      const distance = (icon: ChatIcon) => Math.min(INITIAL_PAGE_SIZE,
        i - (behind.get(icon) ?? -Infinity), (ahead.get(icon)?.at(-1) ?? Infinity) - i)
      choice = row.choices.reduce((best,c) => distance(c) > distance(best) ? c : best)
    }
    automatic.set(row.id,choice)
    cache.set(row.key,choice)
    behind.set(picked.get(row.id) || choice,i)
  }
  return { automatic, cache }
}
