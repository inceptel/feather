import { createSignal, For, onMount, Show } from 'solid-js'
import { ChevronRight, FolderOpen, LoaderCircle, PanelsTopLeft, Search, SquareTerminal, X } from 'lucide-solid'
import { ChatActions } from '../components/ChatOverflow'
import { CHAT_START_ERROR, createChat, deleteChat, fetchAgents, interruptChat, resumeChat, setAutopilot, type AgentInfo } from '../api'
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
      setError(CHAT_START_ERROR)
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
  id: string; capture: () => void; working: boolean; find: () => void; promptsOnly: boolean; prompts: () => void; notify: (text: string) => void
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
  async function run(task: () => Promise<unknown>, message: string, failure = 'Couldn’t complete that action. Try again.') {
    if (hold()) return
    setHold(true); setError('')
    try {
      await task()
      props.dismiss()
      if (message) props.notify(message)
    } catch (e) {
      console.warn('[menu] failed', e)
      setError(failure)
    } finally { setHold(false) }
  }
  const link = () => navigator.clipboard.writeText(location.origin + apiUrl('/') + '#' + id)
  const [allFiles, setAllFiles] = createSignal(false)
  const files = () => props.desk.group()?.tabs || []
  const rows = () => !allFiles() && files().length <= 3 ? tabTree(files())
    : files().slice(allFiles() ? 0 : -3).reverse().map(tab => ({ tab, level: 0 }))
  const openFiles = () => <For each={rows()}>{row =>
    <div class="tab-child" style={{ '--nest': Math.min(4, row.level) }} data-level={row.level}>
      <button class="hit-row" onClick={() => choose(() => props.desk.selectTab(id, row.tab.id))}>
        <FileGlyph resource={row.tab}/>
        <span class="hit-body"><strong>{row.tab.title}</strong><small>{fileInfo(row.tab)}</small></span>
      </button>
      <Round label={'Close ' + row.tab.title} press={() => props.desk.close(id, row.tab.id)}><X size={17}/></Round>
    </div>
  }</For>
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
  const all = () => <Sheet title="Open files" class="chat-menu" dismiss={props.dismiss}>
    <button class="menu-line" onClick={() => choose(() => props.desk.closeAll(id))}><X/>Close all</button>
    {openFiles()}
  </Sheet>
  return <Show when={!allFiles() || !files().length} fallback={all()}>
    <Show when={!editing()} fallback={<NameAndIcon {...props}/>}>
      <Sheet title={titleFor(session())} class="chat-menu" dismiss={props.dismiss} hold={hold()}>
        <Show when={error()}><p role="alert" class="rose">{error()}</p></Show>
        <button class="menu-line" disabled={hold()} onClick={() => void run(terminal, '', CHAT_START_ERROR)}><SquareTerminal/>Terminal</button>
        <button class="menu-line" onClick={() => choose(() => props.desk.chat(id, 'files'))}><FolderOpen/>Files</button>
        <Show when={files().length}>
          <h3 class="section-label">Open files</h3>
          {openFiles()}
          <Show when={files().length > 3}>
            <button class="menu-line all-files" onClick={() => setAllFiles(true)}>
              <PanelsTopLeft/><span>All {files().length} open files</span><ChevronRight/>
            </button>
          </Show>
        </Show>
        <button class="menu-line" onClick={() => choose(props.find)}><Search/>Find in chat</button>
        <ChatActions chatId={id} session={session()} working={props.working} pinned={directory.pinned(id)}
          promptsOnly={props.promptsOnly} onClose={props.dismiss} onRename={() => setEditing(true)}
          onKeepWorking={() => void run(toggleAuto, auto() ? 'Ongoing work stopped' : 'This chat will keep working')}
          onInterrupt={() => void run(() => interruptChat(id), 'Interrupt sent')}
          onTogglePin={() => void run(() => directory.updatePins(id), directory.pinned(id) ? 'Chat unpinned' : 'Chat pinned')}
          onTogglePromptsOnly={() => choose(props.prompts)}
          onArchive={() => confirming() ? void run(archive, 'Chat archived') : setConfirming(true)}
          phone={{
            glyph: <ChatGlyph compact icon={directory.icons.icon(id,titleFor(session()))} agent={session()?.agent}/>,
            confirming: confirming(), onCopy: () => void run(link,'Chat link copied'), onCapture: () => choose(props.capture),
          }}/>
      </Sheet>
    </Show>
  </Show>
}
