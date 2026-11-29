import { For, Show, createEffect, createSignal } from 'solid-js'
import { fetchInbox, markInbox, replyInbox, type InboxCard } from '../api'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'

function ageLabel(ms: number): string {
  const m = Math.floor((Date.now() - ms) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

export function InboxView(props: {
  refreshTick: number
  onOpenChat: (id: string) => void
  onUnreadChange: (n: number) => void
}) {
  const [cards, setCards] = createSignal<InboxCard[]>([])
  const [showArchived, setShowArchived] = createSignal(false)
  const [drafts, setDrafts] = createSignal<Record<string, string>>({})
  const [busyId, setBusyId] = createSignal<string | null>(null)
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})
  let listRef: HTMLDivElement | undefined

  createEffect(() => {
    cards()
    queueMicrotask(() => { if (listRef) enhanceMarkdownDom(listRef) })
  })

  async function load() {
    try {
      const res = await fetchInbox(showArchived())
      setCards(res.cards)
      props.onUnreadChange(res.unread)
    } catch {}
  }

  createEffect(() => {
    props.refreshTick
    showArchived()
    void load()
  })

  async function sendReply(card: InboxCard) {
    const text = (drafts()[card.id] || '').trim()
    if (!text) return
    setBusyId(card.id)
    try {
      await replyInbox(card.id, text)
      setDrafts(d => ({ ...d, [card.id]: '' }))
      await load()
    } finally { setBusyId(null) }
  }

  async function archive(card: InboxCard, archived = true) {
    await markInbox(card.id, { archived, unread: false })
    await load()
  }

  const needsYou = () => cards().filter(c => c.kind === 'needs_you' && !c.archived)
  const others = () => cards().filter(c => c.kind !== 'needs_you' || c.archived)

  function renderCard(card: InboxCard) {
    return (
      <div class={`card ${card.kind === 'needs_you' && !card.archived ? 'card-needs' : ''}`} data-testid="inbox-card">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
          <Show when={card.kind === 'needs_you'}><span class="badge" style={{ background: 'rgba(240,180,76,0.2)', color: 'var(--warn)' }}>Needs you</span></Show>
          <Show when={card.agent}><span class={`badge badge-${card.agent}`}>{card.agent}</span></Show>
          <strong style={{ flex: '1', 'font-size': '15px' }}>{card.headline}</strong>
          <span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>{ageLabel(card.updatedAt)}</span>
        </div>

        <div class="markdown" style={{ color: 'var(--text-secondary)', 'font-size': '13.5px' }} innerHTML={renderMarkdown(card.summary || '')} />

        <Show when={card.question}>
          <div style={{ padding: '8px 12px', 'border-radius': '8px', background: 'rgba(240,180,76,0.1)', border: '1px solid rgba(240,180,76,0.3)', color: 'var(--warn)', 'font-size': '13px' }}>
            {card.question}
          </div>
        </Show>

        <Show when={card.rawText && expanded()[card.id]}>
          <pre class="tool-pre" style={{ background: 'var(--bg-base)', 'border-radius': '8px', border: '1px solid var(--border-subtle)' }}>{card.rawText}</pre>
        </Show>

        <Show when={card.lastReply}>{(r) => (
          <div style={{ 'font-size': '12px', color: 'var(--text-muted)' }}>Last reply: “{r().text}”</div>
        )}</Show>

        <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap' }}>
          <input
            class="search-input"
            style={{ flex: '1', 'min-width': '180px' }}
            placeholder={card.sessionId ? `Reply directly to ${card.chatTitle}…` : 'Reply (opens a new chat)…'}
            value={drafts()[card.id] || ''}
            onInput={e => setDrafts(d => ({ ...d, [card.id]: e.currentTarget.value }))}
            onKeyDown={e => { if (e.key === 'Enter') void sendReply(card) }}
          />
          <button class="btn btn-primary" disabled={busyId() === card.id} onClick={() => sendReply(card)}>
            {busyId() === card.id ? 'Sending…' : 'Reply'}
          </button>
          <Show when={card.sessionId}>
            <button class="btn" onClick={() => props.onOpenChat(card.sessionId!)}>Open chat</button>
          </Show>
          <Show when={card.rawText}>
            <button class="btn btn-ghost" onClick={() => setExpanded(e => ({ ...e, [card.id]: !e[card.id] }))}>
              {expanded()[card.id] ? 'Less' : 'Full'}
            </button>
          </Show>
          <button class="btn btn-ghost" onClick={() => archive(card, !card.archived)}>{card.archived ? 'Restore' : 'Done'}</button>
        </div>
      </div>
    )
  }

  return (
    <div class="scroll-body">
      <div class="page-wrap" ref={listRef}>
        <div style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}>
          <h2 style={{ margin: '0', flex: '1' }}>Inbox</h2>
          <button class="btn" onClick={() => setShowArchived(!showArchived())}>{showArchived() ? 'Hide done' : 'Show done'}</button>
          <button class="btn" onClick={() => load()}>Refresh</button>
        </div>

        <Show when={needsYou().length > 0}>
          <div class="section-label" style={{ padding: '0' }}>Needs Your Input ({needsYou().length})</div>
          <For each={needsYou()}>{renderCard}</For>
        </Show>

        <Show when={others().length > 0}>
          <div class="section-label" style={{ padding: '0' }}>Updates & Digests</div>
          <For each={others()}>{renderCard}</For>
        </Show>

        <Show when={cards().length === 0}>
          <div class="card" style={{ color: 'var(--text-muted)', 'text-align': 'center', padding: '32px' }}>
            Inbox zero. Finished chats, blocked Autopilot runs, and Caretaker digests appear here with crisp 2-sentence cards — reply directly to talk to the owning chat.
          </div>
        </Show>
      </div>
    </div>
  )
}
