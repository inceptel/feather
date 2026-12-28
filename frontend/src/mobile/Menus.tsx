import { MocapMenuItem } from '../components/VoiceMotionBar'
import { createSignal, For, onMount, Show } from 'solid-js'
import { Archive, Bug, ChevronRight, CircleStop, Copy, FileDown, FolderOpen, LoaderCircle, MessageSquareText, Pin,
  PinOff, Repeat, Search, Settings2, SquareTerminal, X } from 'lucide-solid'
import { createChat, deleteChat, fetchAgents, interruptChat, resumeChat, setAutopilot, type AgentInfo } from '../api'
import { apiUrl } from '../lib/path'
import { AgentIcon } from '../components/AgentIcon'
import { rememberAgentNames, splitAgentLabel } from '../lib/agentLabel'
import { ChatGlyph, NameAndIcon } from './ChatGlyph'
import { tabTree } from './workspace'
import { FileGlyph, fileInfo, Round, Sheet, Warning } from './controls'
import { titleFor } from './library'
import type { Desk, Directory } from './state'

type Shared = { desk: Desk; directory: Directory; dismiss: () => void }

export function NewChat(props: Shared) {
  const [agents, setAgents] = createSignal<AgentInfo[]>([])
  const [preferred, setPreferred] = createSignal('')
  const [error,setError] = createSignal('')
  const [loading,setLoading] = createSignal(true)
  const [working,setWorking] = createSignal('')
  const [name,setName] = createSignal('')
  let attempt: { agent: string; title: string; requestId: string } | undefined
  async function load() {
    setLoading(true); setError('')
    try {
      const res = await fetchAgents()
      rememberAgentNames(res.agents)
      const available = res.agents.filter(a => a.available)
      const last = props.directory.get(props.desk.ws().recent[0])?.agent
      const first = available.find(a => a.id === res.defaultAgent)?.id || available.find(a => a.id === last)?.id || available[0]?.id || ''
      setPreferred(first)
      setAgents(available.sort((a,b) => +(b.id === first) - +(a.id === first)))
      if (!available.length) setError('No agents available.')
    } catch (e) {
      console.warn('[new chat] could not fetch agents', e)
      setError('Couldn’t load your agents.')
    } finally { setLoading(false) }
  }
  onMount(() => void load())

  async function start(agent: string) {
    if (working()) return
    const title = name().trim()
    if (!attempt || attempt.agent !== agent || attempt.title !== title) {
      attempt = { agent, title, requestId: crypto.randomUUID() }
    }
    setError(''); setWorking(agent)
    try {
      const chat = await createChat({ ...attempt, title: title || undefined })
      if (!chat.id) throw new Error('No chat ID')
      props.directory.include({ ...chat, title: chat.title || title || 'New chat',
        updatedAt: new Date().toISOString(), isActive: true, hasTmux: true, hasFrontPage: false, autopilot: null })
      props.dismiss()
      props.desk.chat(chat.id)
      props.directory.schedule()
    } catch (e) {
      console.warn('[new chat] failed', e)
      setError('Couldn’t start a chat. Tap the agent to retry.')
    } finally { setWorking('') }
  }
  return <Sheet title="New chat" dismiss={props.dismiss} hold={!!working()}>
    <input class="mobile-input" placeholder="Chat name (optional)" aria-label="Chat name" maxLength={100}
      value={name()} disabled={!!working()} onInput={e => setName(e.currentTarget.value)} />
    <h3 class="section-label">Start with</h3>
    <Show when={loading()}>Loading agents…</Show>
    <Show when={error() && !agents().length}><Warning text={error()} retry={() => void load()} /></Show>
    <Show when={error() && agents().length}><p class="rose" role="alert">{error()}</p></Show>
    <For each={agents()}>{a =>
      <button class="menu-line ai-row" onClick={() => void start(a.id)} disabled={!!working()}>
        <AgentIcon label={a.label}/>
        <span>{splitAgentLabel(a.label).name} <Show when={splitAgentLabel(a.label).version}>{v => <small>{v()}</small>}</Show></span>
        <Show when={preferred() === a.id && !working()}><small>Suggested</small></Show>
        <Show when={working() === a.id} fallback={<ChevronRight size={17}/>}><LoaderCircle class="spin" size={19}/></Show>
      </button>
    }</For>
  </Sheet>
}

export function ChatMenu(props: Shared & {
  id: string; helpers: () => void; capture: () => void; working: boolean; find: () => void; promptsOnly: boolean; prompts: () => void; notify: (text: string) => void
}) {
  const { directory, id } = props
  const [editing, setEditing] = createSignal(false)
  const [error, setError] = createSignal('')
  const [hold, setHold] = createSignal(false)
  const [confirming, setConfirming] = createSignal(false)
  const session = () => directory.get(id)
  const auto = () => !!session()?.autopilot?.enabled
  async function toggleAuto() {
    const state = await setAutopilot(id, !auto())
    const current = session()
    if (current) directory.include({ ...current, autopilot: state })
    directory.schedule()
  }
  async function archive() {
    await deleteChat(id)
    props.desk.go({ home: 'chats' })
    directory.reload()
  }
  async function run(task: () => Promise<unknown>, message: string) {
    if (hold()) return
    setHold(true); setError('')
    try {
      await task()
      props.dismiss()
      if (message) props.notify(message)
    } catch (e) {
      console.warn('[menu] failed', e)
      setError('Couldn’t complete that action. Try again.')
    } finally { setHold(false) }
  }
  const link = () => navigator.clipboard.writeText(location.origin + apiUrl('/') + '#' + id)
  const files = () => props.desk.group()?.tabs || []
  function choose(action: () => void) {
    props.dismiss()
    action()
  }
  async function terminal() {
    const s = session()
    if (s && !s.archived && !s.hasTmux && !s.isActive) {
      await resumeChat(id)
      await directory.refresh()
    }
    props.desk.chat(id, 'terminal')
  }
  return <Show when={!editing()} fallback={<NameAndIcon {...props}/>}>
    <Sheet title={titleFor(session())} class="chat-menu" dismiss={props.dismiss} hold={hold()}>
      <Show when={error()}><p role="alert" class="rose">{error()}</p></Show>
      <button class="menu-line" disabled={hold()} onClick={() => void run(terminal, '')}><SquareTerminal/>Terminal</button>
      <button class="menu-line" onClick={() => choose(() => props.desk.chat(id, 'files'))}><FolderOpen/>Files</button>
      <Show when={files().length}>
        <h3 class="section-label">Open files</h3>
        <For each={tabTree(files())}>{row =>
          <div class="tab-child" style={{ '--nest': Math.min(4, row.level) }} data-level={row.level}>
            <button class="hit-row" onClick={() => choose(() => props.desk.selectTab(id, row.tab.id))}>
              <FileGlyph resource={row.tab}/>
              <span class="hit-body"><strong>{row.tab.title}</strong><small>{fileInfo(row.tab)}</small></span>
            </button>
            <Round label={'Close ' + row.tab.title} press={() => props.desk.close(id, row.tab.id)}><X size={17}/></Round>
          </div>
        }</For>
      </Show>
      <button class="menu-line" onClick={() => choose(props.find)}><Search/>Find in chat</button>
      <Show when={session() && !session()?.archived}>
        <button class="menu-line" classList={{ rose: auto() }} aria-pressed={auto()}
          onClick={() => void run(toggleAuto, auto() ? 'Ongoing work stopped' : 'This chat will keep working')}>
          <Repeat/><span>{auto() ? 'Stop auto' : 'Keep working'}</span><small>{auto() ? 'On' : 'Off'}</small>
        </button>
        <Show when={props.working}>
          <button class="menu-line" onClick={() => void run(() => interruptChat(id), 'Interrupt sent')}><CircleStop/>Interrupt</button>
        </Show>
      </Show>
      <button class="menu-line" onClick={() => void run(() => directory.updatePins(id), directory.pinned(id) ? 'Chat unpinned' : 'Chat pinned')}>
        {directory.pinned(id) ? <><PinOff/>Unpin chat</> : <><Pin/>Pin chat</>}
      </button>
      <button class="menu-line" onClick={() => setEditing(true)}>
        <ChatGlyph compact icon={directory.icons.icon(id,titleFor(session()))} agent={session()?.agent}/>Name and icon
      </button>
      <button class="menu-line" onClick={() => choose(props.prompts)}><MessageSquareText/>{props.promptsOnly ? 'Show all messages' : 'Prompts only'}</button>
      <button class="menu-line" onClick={() => void run(link,'Chat link copied')}><Copy/>Copy chat link</button>
      <a class="menu-line" href={apiUrl('/api/sessions/' + id + '/export')} target="_blank" rel="noopener" onClick={props.dismiss}><FileDown/>Export Markdown</a>
      <Show when={session()}><button class="menu-line" onClick={() => choose(props.helpers)}><Settings2/>Chat helpers</button></Show>
      <MocapMenuItem onDone={props.dismiss}/>
      <button class="menu-line" onClick={() => choose(props.capture)}><Bug/>Report a bug</button>
      <Show when={session() && !session()?.archived}>
        <button class="menu-line rose" onClick={() => confirming() ? void run(archive, 'Chat archived') : setConfirming(true)}>
          <Archive/>{confirming() ? 'Tap again to archive. The transcript is kept.' : 'Archive chat'}
        </button>
      </Show>
    </Sheet>
  </Show>
}
