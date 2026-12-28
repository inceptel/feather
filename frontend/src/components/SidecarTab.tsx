import { Count, Icon } from './Icon'
import { agentTitle } from '../lib/agentLabel'
import { ChatLink } from './ChatLink'
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { addSidecarPeer, createSidecar, deleteSidecar, fetchSidecar, fetchSidecars, postSidecar, removeSidecarPeer, type AgentInfo, type NestedSidecar, type SidecarGroup, type SidecarMessage } from '../api'
import { apiUrl } from '../lib/path'

function shortTime(iso?: string): string {
  if (!iso) return ''
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (!Number.isFinite(m) || m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

export function SidecarTab(props: {
  sessionId: string
  cwd: string
  agents: AgentInfo[]
  nestedSidecars?: NestedSidecar[]
  onOpenChat: (id: string) => void
  confirm: (title: string, msg?: string) => Promise<boolean>
}) {
  const [groups, setGroups] = createSignal<SidecarGroup[]>([])
  const [activeId, setActiveId] = createSignal<string | null>(null)
  const [thread, setThread] = createSignal<SidecarMessage[]>([])
  const [role, setRole] = createSignal('peer')
  const [agent, setAgent] = createSignal('codex')
  const [task, setTask] = createSignal('')
  const [toRole, setToRole] = createSignal('all')
  const [msgText, setMsgText] = createSignal('')
  const [subcallFilter, setSubcallFilter] = createSignal('')
  const [error, setError] = createSignal('')

  let groupLoadGen = 0
  let threadLoadGen = 0
  const myGroups = () => groups().filter(g => g.members.some(m => m.sessionId === props.sessionId))
  const currentGroup = () => myGroups().find(g => g.id === activeId()) || myGroups()[0] || null
  const ephemeralPeers = createMemo(() => {
    const out: NestedSidecar['peers'] = []
    for (const g of props.nestedSidecars || []) {
      for (const p of g.peers || []) {
        if (p.ephemeral || g.id.startsWith('subcalls:')) out.push(p)
      }
    }
    return out
  })
  const filteredSubcalls = createMemo(() => {
    const q = subcallFilter().trim().toLowerCase()
    if (!q) return ephemeralPeers()
    return ephemeralPeers().filter(p =>
      `${p.role} ${p.agent || ''} ${p.title || ''}`.toLowerCase().includes(q),
    )
  })

  async function loadGroups(sid = props.sessionId) {
    const myGen = ++groupLoadGen
    try {
      const res = await fetchSidecars()
      if (myGen !== groupLoadGen || props.sessionId !== sid) return
      setGroups(res.groups)
      setError('')
      const mine = res.groups.filter(g => g.members.some(m => m.sessionId === sid))
      if (mine.length && (!activeId() || !mine.some(g => g.id === activeId()))) setActiveId(mine[0].id)
    } catch (e: any) {
      if (myGen !== groupLoadGen) return
      setError(e?.message || 'Failed to load sidecars')
    }
  }

  createEffect(() => {
    const sid = props.sessionId
    setActiveId(null)
    setThread([])
    setError('')
    void loadGroups(sid)
  })

  createEffect(() => {
    const g = currentGroup()
    const myGen = ++threadLoadGen
    if (!g) { setThread([]); return }
    setThread([])
    void fetchSidecar(g.id).then(r => { if (myGen === threadLoadGen) setThread(r.thread) }).catch(e => {
      if (myGen === threadLoadGen) setError(e?.message || 'Failed to load sidecar thread')
    })
    const es = new EventSource(apiUrl(`/api/sidecar/${g.id}/stream`))
    es.addEventListener('message', (ev: MessageEvent) => {
      if (myGen !== threadLoadGen) return
      try {
        const m = JSON.parse(ev.data)
        setThread(prev => prev.some(x => x.seq === m.seq) ? prev : [...prev, m])
      } catch {}
    })
    onCleanup(() => es.close())
  })

  async function spawnOrAdd() {
    setError('')
    try {
      const g = currentGroup()
      if (g && g.status === 'active') {
        await addSidecarPeer(g.id, { role: role().trim() || 'peer', agent: agent(), cwd: props.cwd, task: task().trim() })
      } else {
        const created = await createSidecar({
          driverSessionId: props.sessionId,
          cwd: props.cwd,
          agent: agent(),
          task: task().trim(),
          peers: [{ role: role().trim() || 'peer', agent: agent(), task: task().trim() }],
        })
        setActiveId(created.group.id)
      }
      setRole('peer'); setTask('')
      await loadGroups()
    } catch (e: any) { setError(e?.message || 'Could not spawn peer') }
  }

  async function send() {
    const g = currentGroup()
    if (!g || !msgText().trim()) return
    try {
      await postSidecar(g.id, toRole(), msgText().trim())
      setMsgText('')
    } catch (e: any) { setError(e?.message || 'Send failed') }
  }

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <Show when={error()}><div class="card" style={{ color: 'var(--danger)' }}>{error()}</div></Show>

        <div class="card">
          <strong>{currentGroup()?.status === 'active' ? 'Add Sidecar Peer' : 'Start Sidecar Group'}</strong>
          <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap' }}>
            <input class="search-input" style={{ flex: '1', 'min-width': '120px' }} placeholder="Role (e.g. reviewer, perf)" value={role()} onInput={e => setRole(e.currentTarget.value)} />
            <select class="search-input" style={{ width: '170px' }} value={agent()} onChange={e => setAgent(e.currentTarget.value)}>
              <For each={props.agents.filter(a => a.available)}>{(a) => <option value={a.id}>{agentTitle(a.label)}</option>}</For>
            </select>
          </div>
          <input class="search-input" placeholder="Initial task / brief (optional)" value={task()} onInput={e => setTask(e.currentTarget.value)} />
          <div>
            <button class="btn btn-primary" onClick={spawnOrAdd}>
              <Icon name="plus" size={16}/>{currentGroup()?.status === 'active' ? 'Add Peer' : 'Spawn Sidecar'}
            </button>
          </div>
        </div>

        <Show when={myGroups().length > 1}>
          <div style={{ display: 'flex', gap: '6px', 'flex-wrap': 'wrap' }}>
            <For each={myGroups()}>{(grp, idx) => (
              <button
                type="button"
                class={`pill ${currentGroup()?.id === grp.id ? 'active' : ''}`}
                onClick={() => setActiveId(grp.id)}
              >
                Group #{idx() + 1} · {grp.members.filter(m => m.spawned).map(m => m.role).join(', ') || grp.status}
              </button>
            )}</For>
          </div>
        </Show>

        <Show when={currentGroup()}>{(g) => (
          <div class="card">
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
              <strong style={{ flex: '1' }}>Group · {g().status}</strong>
              <button class="btn btn-danger" onClick={async () => {
                if (!(await props.confirm('Close sidecar group?', 'Stops spawned peer tmux panes. Transcripts stay archived on disk.'))) return
                await deleteSidecar(g().id)
                await loadGroups()
              }}>Close group</button>
            </div>
            <div class="chip-row">
              <For each={g().members}>{(m) => (
                <span class="chip">
                  <ChatLink chatId={m.sessionId} class="btn-ghost" style={{ border: 'none', cursor: 'pointer', padding: '0' }} open={() => props.onOpenChat(m.sessionId)}>
                    {m.role} <Show when={m.agent}><span class={`badge badge-${m.agent}`}>{m.agent}</span></Show>
                  </ChatLink>
                  <Show when={m.spawned}>
                    <button class="btn-ghost" style={{ border: 'none', cursor: 'pointer', color: 'var(--danger)' }}
                      onClick={async () => {
                        if (!(await props.confirm(`Stop peer "${m.role}"?`, 'Stops its tmux pane and archives the peer session.'))) return
                        await removeSidecarPeer(g().id, m.role); await loadGroups()
                      }} aria-label={`Stop ${m.role}`}><Icon name="close" size={14}/></button>
                  </Show>
                </span>
              )}</For>
            </div>

            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px', 'max-height': '45vh', 'overflow-y': 'auto', padding: '4px 0' }}>
              <For each={thread()} fallback={<div style={{ color: 'var(--text-muted)', 'font-size': '13px' }}>No sidecar messages yet.</div>}>{(m) => (
                <div style={{ padding: '8px 12px', 'border-radius': '8px', background: 'var(--bg-base)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px' }}>
                    <strong>{m.from}</strong><Icon name="right" size={12}/>{m.to} · #{m.seq}
                  </div>
                  <div style={{ 'white-space': 'pre-wrap', 'font-size': '13px' }}>{m.text}</div>
                </div>
              )}</For>
            </div>

            <Show when={g().status === 'active'}>
              <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap' }}>
                <select class="search-input" style={{ width: '130px' }} value={toRole()} onChange={e => setToRole(e.currentTarget.value)}>
                  <option value="all">To: all</option>
                  <For each={g().members.filter(m => m.role !== 'driver')}>{(m) => <option value={m.role}>To: {m.role}</option>}</For>
                </select>
                <input class="search-input" style={{ flex: '1', 'min-width': '160px' }} placeholder="Message sidecar…" value={msgText()}
                  onInput={e => setMsgText(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter') void send() }} />
                <button class="btn btn-primary" onClick={send}>Post</button>
              </div>
            </Show>
          </div>
        )}</Show>

        <Show when={ephemeralPeers().length > 0}>
          <div class="card" data-testid="ephemeral-subcalls-card">
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
              <strong class="with-count" style={{ flex: '1' }}>Ephemeral sub-calls <Count n={ephemeralPeers().length}/></strong>
              <Show when={ephemeralPeers().length > 5}>
                <input
                  class="search-input"
                  style={{ width: '200px', 'min-height': '36px', padding: '4px 10px' }}
                  placeholder="Filter sub-calls…"
                  value={subcallFilter()}
                  onInput={e => setSubcallFilter(e.currentTarget.value)}
                />
              </Show>
            </div>
            <div class="subcall-list">
              <For each={filteredSubcalls()} fallback={<div class="muted" style={{ 'font-size': '12.5px' }}>No matching sub-calls.</div>}>{(p) => (
                <button type="button" class="subcall-row" onClick={() => props.onOpenChat(p.sessionId)}>
                  <span class="subcall-role">{p.role}</span>
                  <Show when={p.agent}><span class={`badge badge-${p.agent}`}>{p.agent}</span></Show>
                  <span class="subcall-title">{p.title || p.sessionId.slice(0, 8)}</span>
                  <span class="chat-row-time">{shortTime(p.updatedAt)}</span>
                </button>
              )}</For>
            </div>
          </div>
        </Show>
      </div>
    </div>
  )
}
