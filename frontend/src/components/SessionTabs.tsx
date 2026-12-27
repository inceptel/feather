import { ReplyThread } from '../replies/ReplyActions'
import { lazy, Show, Suspense } from 'solid-js'
import { resumeChat, type AgentInfo, type SessionItem } from '../api'
import type { createChatSession } from '../lib/useChatSession'
import { LiveThread } from '../live/LiveThread'
import { Composer, type ComposerApi } from './Composer'
import { DiffTab } from './FilesView'
import { FrontPageTab } from './FrontPageTab'
import { MessageView } from './MessageView'
import { SidecarTab } from './SidecarTab'
import type { RouteView } from './Sidebar'

export const Terminal = lazy(() => import('./Terminal').then(m => ({ default: m.Terminal })))
type Tab = NonNullable<Extract<RouteView, {kind:'chat'}>['tab']>

export function SessionTabs(props: {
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
  const { chat, setChatTab, navigate, refreshSessions, askConfirm, setPreview } = props
  return <>
    <div class="pill-tabs">
      <button class={`pill ${props.tab === 'chat' ? 'active' : ''}`} onClick={() => setChatTab('chat')}>Chat</button>
      <button class={`pill ${props.tab === 'page' ? 'active' : ''}`} onClick={() => setChatTab('page')}>
        {props.session?.hasFrontPage ? 'Page' : 'Links'}
      </button>
      <button class={`pill ${props.tab === 'sidecar' ? 'active' : ''}`} onClick={() => setChatTab('sidecar')}>
        Sidecar
        <Show when={(props.session?.sidecars || []).reduce((n, g) => n + (g.peers?.length || 0), 0) > 0}>
          <span class="pill-count">{(props.session?.sidecars || []).reduce((n, g) => n + (g.peers?.length || 0), 0)}</span>
        </Show>
      </button>
      <button class={`pill ${props.tab === 'diff' ? 'active' : ''}`} onClick={() => setChatTab('diff')}>Diff</button>
      <button class={`pill ${props.tab === 'terminal' ? 'active' : ''}`} onClick={() => setChatTab('terminal')}>Terminal</button>
      <Show when={props.session?.cwd}>
        <button class="pill" onClick={() => navigate({ kind: 'files', dir: props.session!.cwd })}>Folder</button>
      </Show>
    </div>
    <Show when={props.tab === 'chat'}>
      <LiveThread sessionId={props.sessionId} active={props.active}>
        <ReplyThread sessionId={props.sessionId}>
          <MessageView
            sessionId={props.sessionId}
            cwd={props.session?.cwd}
            messages={chat.messages()}
            hasMore={chat.hasMore()} loadingMore={chat.loadingMore()}
            loading={chat.loading()}
            onLoadMore={chat.handleLoadMore}
            onOpenFile={(p, line) => setPreview({ path: p, line })}
            liveStreamText={chat.liveStream()}
            working={chat.working()}
            activeToolIntent={chat.activeIntent()}
            promptsOnly={props.promptsOnly}
            onExitPromptsOnly={props.onExitPromptsOnly}
          />
          <Composer sessionId={props.sessionId} session={props.session ?? null} messages={chat.messages()} onSend={chat.handleSend} onMountRef={props.onComposer} />
        </ReplyThread>
      </LiveThread>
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
          <Terminal sessionId={props.sessionId} onDisconnected={() => void refreshSessions()} />
        </Show>
      </Suspense>
    </Show>
  </>
}
