import { MocapMenuItem } from '../components/VoiceMotionBar'
import { KeyboardBumpControl } from '../components/KeyboardBumpControl'
import { createSignal, For, onMount, Show } from 'solid-js'
import { ArrowUpRight, Check, ChevronRight, Copy, Monitor, PencilLine, Pin, PinOff, RefreshCw, Search } from 'lucide-solid'
import { createChat, fetchAgents, renameChat, type AgentInfo } from '../api'
import { desktopUrl } from '../lib/navigation'
import { apiUrl } from '../lib/path'
import { agentTint, ChatGlyph, IconPicker } from './ChatGlyph'
import { Sheet, Warning } from './controls'
import { agentName, titleFor } from './library'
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
      <button class="menu-line" onClick={() => void start(a.id)} disabled={!!working()}>
        <span class={'agent-mark ' + agentTint(a.id)}>{agentName(a.id).charAt(0)}</span>
        <span>{agentName(a.id)}</span>
        <Show when={preferred() === a.id && !working()}><small>Suggested</small></Show>
        <Show when={working() === a.id} fallback={<ChevronRight size={17}/>}>Starting…</Show>
      </button>
    }</For>
  </Sheet>
}

export function ChatMenu(props: Shared & {
  id: string; refresh: () => void; find: () => void; notify: (text: string) => void
}) {
  const { directory, id } = props
  const [picking,setPicking] = createSignal(false)
  const [editing, setEditing] = createSignal(false)
  const [name, setName] = createSignal(titleFor(directory.get(id)))
  const [error, setError] = createSignal('')
  const [hold, setHold] = createSignal(false)
  async function run(task: () => Promise<unknown>, message: string) {
    if (hold()) return
    setHold(true); setError('')
    try {
      await task()
      props.dismiss()
      props.notify(message)
    } catch (e) {
      console.warn('[menu] failed', e)
      setError('Couldn’t complete that action. Try again.')
    } finally { setHold(false) }
  }
  const link = () => navigator.clipboard.writeText(location.origin + apiUrl('/') + '#' + id)
  async function rename() {
    await renameChat(id, name().trim())
    const session = directory.get(id)
    if (session) directory.include({ ...session, title: name().trim() })
    directory.schedule()
  }

  return <Show when={!picking()} fallback={<IconPicker {...props}/>}>
    <Sheet title={editing() ? 'Rename chat' : titleFor(directory.get(id))} dismiss={props.dismiss} hold={hold()}>
      <Show when={error()}><p role="alert" class="rose">{error()}</p></Show>
      <Show when={!editing()} fallback={
        <form onSubmit={e => { e.preventDefault(); if (name().trim()) void run(rename,'Chat renamed') }}>
          <input class="mobile-input" aria-label="Chat name" maxLength={100} value={name()}
            ref={el => queueMicrotask(() => { el.focus(); el.select() })} onInput={e => setName(e.currentTarget.value)} />
          <button class="primary" disabled={!name().trim() || hold()}><Check/>Save name</button>
        </form>
      }>
        <button class="menu-line" onClick={() => { props.dismiss(); props.find() }}><Search/>Find in chat</button>
        <button class="menu-line" onClick={() => void run(() => directory.updatePins(id), directory.pinned(id) ? 'Chat unpinned' : 'Chat pinned')}>
          {directory.pinned(id) ? <><PinOff/>Unpin chat</> : <><Pin/>Pin chat</>}
        </button>
        <button class="menu-line" onClick={() => setEditing(true)}><PencilLine/>Rename chat</button>
        <button class="menu-line" onClick={() => setPicking(true)}>
          <ChatGlyph compact icon={directory.icons.icon(id,name())} agent={directory.get(id)?.agent}/>Change icon
        </button>
        <a class="menu-line" href={'#' + id} target="_blank" rel="noopener" onClick={props.dismiss}><ArrowUpRight/>Open in new tab</a>
        <button class="menu-line" onClick={() => void run(link,'Chat link copied')}><Copy/>Copy chat link</button>
        <button class="menu-line" onClick={() => { props.dismiss(); props.refresh() }}><RefreshCw/>Refresh chat</button>
        <MocapMenuItem onDone={props.dismiss}/>
        <KeyboardBumpControl/>
        <a class="menu-line" href={desktopUrl(id)}><Monitor/><span>Full layout</span><ArrowUpRight size={16}/></a>
      </Show>
    </Sheet>
  </Show>
}
