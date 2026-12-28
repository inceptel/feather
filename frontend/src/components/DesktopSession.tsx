import { createReplies, Replies } from '../replies/desk'
import { createEffect, createMemo, createSignal, lazy, onCleanup, Show, Suspense } from 'solid-js'
import { fetchDiffStatus, resumeChat, type AgentInfo, type SessionItem } from '../api'
import type { createChatSession } from '../lib/useChatSession'
import { glide } from '../lib/glide'
import { LiveThread } from '../live/LiveThread'
import { Composer, type ComposerApi } from './Composer'
import { DiffTab } from './FilesView'
import { FrontPageTab } from './FrontPageTab'
import { Count, Icon } from './Icon'
import { MessageView } from './MessageView'
import { SidecarTab } from './SidecarTab'
import type { RouteView } from './Sidebar'

export const Terminal = lazy(() => import('./Terminal').then(m => ({ default: m.Terminal })))
type Tab = NonNullable<Extract<RouteView, {kind:'chat'}>['tab']>

export function DesktopSession(props: {
  sessionId: string
  session?: SessionItem | null
  tab: Tab
  chat: ReturnType<typeof createChatSession>
  setChatTab: (tab: Tab) => void
  navigate: (next: RouteView) => void
  frontTick: number
  agents: AgentInfo[]
  refreshSessions: () => Promise<unknown>
  askConfirm: (title: string, message?: string) => Promise<boolean>
  active: boolean
  setPreview: (file: {path:string; line?:number}) => void
  promptsOnly: boolean
  onExitPromptsOnly: () => void
  onComposer: (api: ComposerApi) => void
}) {
  const replies = createReplies(() => props.sessionId)
  const { chat, setChatTab, navigate, refreshSessions, askConfirm, setPreview } = props
  let tabs!: HTMLDivElement
  glide(() => tabs, '.pill.active')
  const [changed, setChanged] = createSignal('')
  const statusKey = createMemo(() => {
    const s = props.session
    return s?.cwd && props.tab === 'chat' ? s.id + s.updatedAt : ''
  })
  createEffect(() => {
    if (!statusKey()) return
    const id = props.sessionId
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const status = await fetchDiffStatus(id, signal)
        if (!signal.aborted) setChanged(status.changed ? id : '')
      } catch (error) {
        if (!signal.aborted) console.warn('[workspace] could not check for changes', error)
      }
    }, 250)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })
  const peers = () => (props.session?.sidecars || []).reduce((n, g) => n + (g.peers?.length || 0), 0)
  return <>
    <div class="pill-tabs" ref={tabs}>
      <button class={`pill ${props.tab === 'chat' ? 'active' : ''}`} onClick={() => { setChatTab('chat'); chat.reload() }}><Icon name="message" size={15}/>Chat</button>
      <button class={`pill ${props.tab === 'terminal' ? 'active' : ''}`} onClick={() => setChatTab('terminal')}><Icon name="terminal" size={15}/>Terminal</button>
      <button class="pill" onClick={() => navigate({ kind: 'files', dir: props.session?.cwd })}><Icon name="folder" size={15}/>Folder</button>
      <Show when={props.tab === 'sidecar' || props.session?.sidecars?.length || props.session?.isSidecarPeer}>
        <button class={`pill ${props.tab === 'sidecar' ? 'active' : ''}`} onClick={() => setChatTab('sidecar')}>
          <Icon name="sidecar" size={15}/>Sidecar
          <Show when={peers() > 0}><Count n={peers()}/></Show>
        </button>
      </Show>
      <Show when={props.tab === 'diff' || changed() === props.sessionId}>
        <button class={`pill ${props.tab === 'diff' ? 'active' : ''}`} onClick={() => setChatTab('diff')}><Icon name="diff" size={15}/>Diff</button>
      </Show>
      <Show when={props.tab === 'page' || props.session?.hasFrontPage || props.session?.hasLinks}>
        <button class={`pill ${props.tab === 'page' ? 'active' : ''}`} onClick={() => setChatTab('page')}>
          <Icon name={props.session?.hasFrontPage ? 'page' : 'open'} size={15}/>{props.session?.hasFrontPage ? 'Page' : 'Links'}
        </button>
      </Show>
    </div>
    <Show when={props.tab === 'chat'}>
      <Replies.Provider value={replies}><LiveThread sessionId={props.sessionId} active={props.active}>
        <MessageView
          sessionId={props.sessionId}
          agent={props.session?.agent}
          onAnswer={props.session?.archived ? undefined : chat.handleSend}
          cwd={props.session?.cwd}
          messages={chat.messages()}
          hasMore={chat.hasMore()} loadingMore={chat.loadingMore()}
          embeddedError={false} historyStatus={chat.historyStatus()} onRetry={chat.reload} olderFailed={chat.olderFailed()}
          onLoadMore={chat.handleLoadMore}
          onOpenFile={(p, line) => setPreview({ path: p, line })}
          liveStreamText={chat.liveStream()}
          working={chat.working()}
          activeToolIntent={chat.activeIntent()}
          promptsOnly={props.promptsOnly}
          onExitPromptsOnly={props.onExitPromptsOnly}
        />
        <Composer sessionId={props.sessionId} visible={props.active} context={{session:props.session,title:props.session?.title||'',messages:chat.messages()}} onSend={chat.handleSend} onMountRef={props.onComposer} />
      </LiveThread></Replies.Provider>
    </Show>
    <Show when={props.tab === 'page'}>
      <FrontPageTab sessionId={props.sessionId} refreshTick={props.frontTick} onOpenFile={p => setPreview({ path: p })} confirm={askConfirm} />
    </Show>
    <Show when={props.tab === 'sidecar'}>
      <SidecarTab
        sessionId={props.sessionId}
        cwd={props.session?.cwd || ''}
        agents={props.agents}
        nestedSidecars={props.session?.sidecars || []}
        onOpenChat={cid => navigate({ kind: 'chat', id: cid, tab: 'chat' })}
        confirm={askConfirm}
      />
    </Show>
    <Show when={props.tab === 'diff'}>
      <DiffTab sessionId={props.sessionId} />
    </Show>
    <Show when={props.tab === 'terminal'}>
      <Suspense fallback={<div style={{ padding: '24px', color: 'var(--text-muted)' }}>Loading terminal…</div>}>
        <Show when={props.session?.hasTmux || props.session?.isActive} fallback={
          <div class="scroll-body"><div class="page-wrap"><div class="card">
            <div>Session tmux pane is dormant.</div>
            <div><button class="btn btn-primary" onClick={async () => { await resumeChat(props.sessionId); await refreshSessions() }}>Resume session</button></div>
          </div></div></div>
        }>
          <Terminal sessionId={props.sessionId} agent={props.session?.agent} onDisconnected={() => void refreshSessions()} />
        </Show>
      </Suspense>
    </Show>
  </>
}
