import { createEffect, createMemo, createSignal } from 'solid-js'
import { fetchInbox, fetchInboxCopilotStatus, fetchInboxTabs, markInbox,
  type InboxAutoTab, type InboxCard, type InboxCopilotStatus, type InboxCounts } from './inboxApi'
import { countStaleActive, filterInboxCards, type InboxFilter } from './inboxTriage'

const EMPTY_COUNTS: InboxCounts = { action: 0, updates: 0, email: 0, chat: 0, alert: 0, snoozed: 0, unread: 0 }

export function createMailbox(props: { refreshTick: number; onUnreadChange: (n: number) => void }) {
  const [cards, setCards] = createSignal<InboxCard[]>([])
  const [counts, setCounts] = createSignal<InboxCounts>(EMPTY_COUNTS)
  const [filter, setFilter] = createSignal<InboxFilter>('all')
  const [autoTabs, setAutoTabs] = createSignal<InboxAutoTab[]>([])
  const [activeTabId, setActiveTabId] = createSignal<string>('all')
  const [tabsBusy, setTabsBusy] = createSignal(false)
  const [query, setQuery] = createSignal('')
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [mobileInChat, setMobileInChat] = createSignal(false)
  const [copilot, setCopilot] = createSignal<InboxCopilotStatus | null>(null)
  let tabReqSeq = 0

  const isInboxBucket = () => filter() !== 'snoozed' && filter() !== 'done'
  const staleCount = createMemo(() => countStaleActive(cards(), 72))
  const activeCardSet = createMemo(() => new Set(filterInboxCards(cards(), 'all').map(c => c.id)))
  const liveAutoTabs = createMemo(() => {
    const alive = activeCardSet()
    return autoTabs()
      .map(t => ({ ...t, cardIds: t.cardIds.filter(id => alive.has(id)) }))
      .filter(t => t.cardIds.length > 0)
  })
  const activeAutoTab = createMemo(() => liveAutoTabs().find(t => t.id === activeTabId()) || null)

  createEffect(() => {
    if (activeTabId() !== 'all' && autoTabs().length > 0 && !activeAutoTab()) {
      setActiveTabId('all')
    }
  })

  const visible = createMemo(() => {
    let base = filterInboxCards(cards(), filter())
    if (isInboxBucket() && activeTabId() !== 'all') {
      const tab = activeAutoTab()
      if (!tab) return []
      const set = new Set(tab.cardIds)
      base = base.filter(c => set.has(c.id))
    }
    const q = query().trim().toLowerCase()
    if (!q) return base
    return base.filter(c => `${c.chatTitle} ${c.headline} ${c.summary} ${c.question || ''}`.toLowerCase().includes(q))
  })

  const obviousArchives = createMemo(() =>
    visible().filter(c => !c.archived && c.suggestion?.action === 'archive' && (c.suggestion?.confidence ?? 0) >= 0.85),
  )

  const selectedCard = createMemo(() => {
    const id = selectedId()
    const list = visible()
    return list.find(c => c.id === id) || list[0] || null
  })

  async function loadTabs(force = false) {
    const seq = ++tabReqSeq
    setTabsBusy(true)
    try {
      const res = await fetchInboxTabs(force)
      if (seq !== tabReqSeq) return
      const next = res.tabs || []
      setAutoTabs(next)
      if (activeTabId() !== 'all' && !next.some(t => t.id === activeTabId())) {
        setActiveTabId('all')
      }
    } catch (err: any) {
      if (seq === tabReqSeq) console.warn('[inbox] tabs failed:', err?.message || err)
    } finally { if (seq === tabReqSeq) setTabsBusy(false) }
  }

  async function load(refreshTabs = true) {
    try {
      const res = await fetchInbox(filter() === 'done')
      setCards(res.cards)
      if (res.counts) setCounts(res.counts)
      const totalOpen = res.counts
        ? (res.counts.action || 0) + (res.counts.updates || 0)
        : (res.actionCount ?? res.unread)
      props.onUnreadChange(totalOpen)
      if (refreshTabs && isInboxBucket()) void loadTabs(false)
      void fetchInboxCopilotStatus().then(setCopilot).catch(err => console.warn('[inbox] status failed', err))
    } catch (err: any) {
      console.warn('[inbox] load failed:', err?.message || err)
    }
  }

  createEffect(() => {
    void props.refreshTick
    void filter()
    void load()
  })

  function switchTopMode(mode: 'snoozed' | 'inbox' | 'done') {
    setMobileInChat(false)
    setFilter(mode === 'inbox' ? 'all' : mode)
  }

  function selectCard(card: InboxCard) {
    setSelectedId(card.id)
    setMobileInChat(true)
    if (card.unread) {
      setCards(prev => prev.map(c => c.id === card.id ? { ...c, unread: false } : c))
      void markInbox(card.id, { unread: false }).catch(err => console.warn('[inbox] mark read failed', err))
    }
  }

  function advanceAfterRemove(removedId: string) {
    const list = visible()
    const idx = list.findIndex(c => c.id === removedId)
    const next = list[idx + 1] || list[idx - 1] || null
    setSelectedId(next?.id || null)
    if (!next) setMobileInChat(false)
  }

  return {
    counts, filter, setFilter, isInboxBucket, query, setQuery, visible, setCards, staleCount,
    activeAutoTab, activeTabId, setActiveTabId, liveAutoTabs, tabsBusy, loadTabs, load, obviousArchives,
    selectedCard, setSelectedId, selectCard, mobileInChat, setMobileInChat, switchTopMode, advanceAfterRemove,
    copilot, setCopilot,
  }
}
