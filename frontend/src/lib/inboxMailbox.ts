import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { clearInboxForChat, fetchInbox, type InboxCard } from './inboxApi'
import type { InboxFilter } from './inboxTriage'

// One list for the badge and the page. Keep search, mailbox and position when
// the user follows a card to its chat, even as the chat clears its updates.
export function createMailbox(chat: () => string | null) {
  const [cards, setCards] = createStore<InboxCard[]>([])
  const [filter, setFilter] = createSignal<InboxFilter>('inbox')
  const [query, setQuery] = createSignal('')
  const [count, setCount] = createSignal(0)
  const [loaded, setLoaded] = createSignal(false)
  const [error, setError] = createSignal('')
  let version = 0

  async function refresh() {
    const current = ++version
    try {
      const result = await fetchInbox(filter() === 'archive')
      if (current !== version) return
      if (!Array.isArray(result.cards)) throw new Error('Invalid inbox')
      setCards(reconcile(result.cards))
      setCount(result.unread)
      setLoaded(true)
      setError('')
    } catch (e) {
      if (current !== version) return
      console.warn('[inbox] load failed', e)
      setError('Couldn’t load the Inbox.')
    }
  }

  function select(next: InboxFilter) {
    if (next === 'archive' && filter() !== next) setLoaded(false)
    setFilter(next)
    void refresh()
  }

  function showLatest() {
    setQuery('')
    box.scroll = 0
    select('inbox')
  }

  createEffect(() => {
    const id = chat()
    if (id) void clearInboxForChat(id).catch(e => console.warn('[inbox] clear failed', e))
  })
  onMount(() => void refresh())
  onCleanup(() => { version++ })
  const box = { cards, count, filter, select, showLatest, query, setQuery, refresh, error, loaded, scroll: 0 }
  return box
}

export type Mailbox = ReturnType<typeof createMailbox>
