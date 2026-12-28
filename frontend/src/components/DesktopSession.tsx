import { createReplies, Replies } from '../replies/desk'
import { createSignal, lazy, Show, Suspense } from 'solid-js'
import { CHAT_START_ERROR, resumeChat, type AgentInfo, type SessionItem } from '../api'
import type { createChatSession } from '../lib/useChatSession'
import { LiveThread } from '../live/LiveThread'
import { Composer, type ComposerApi } from './Composer'
import { DiffTab } from './FilesView'
import { FrontPageTab } from './FrontPageTab'
import { MessageView } from './MessageView'
import { SidecarTab } from './SidecarTab'
import type { ChatTab, RouteView } from './Sidebar'

export const Terminal = lazy(() => import('./Terminal').then(m => ({ default: m.Terminal })))

export function DesktopSession(props: {
  sessionId: string
  session?: SessionItem | null
  tab: ChatTab
  chat: ReturnType<typeof createChatSession>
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
  const { chat, navigate, refreshSessions, askConfirm, setPreview } = props
  const [failed, setFailed] = createSignal<string>()
  async function resume() {
    const id = props.sessionId
    setFailed(undefined)
    try {
      await resumeChat(id)
      await refreshSessions()
    } catch (e) {
      console.warn('[terminal] could not resume', e)
      setFailed(id)
    }
  }
  return <>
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
            <Show when={failed() === props.sessionId}><p role="alert">{CHAT_START_ERROR}</p></Show>
            <div><button class="btn btn-primary" onClick={resume}>Resume session</button></div>
          </div></div></div>
        }>
          <Terminal sessionId={props.sessionId} agent={props.session?.agent} onDisconnected={() => void refreshSessions()} />
        </Show>
      </Suspense>
    </Show>
  </>
}
