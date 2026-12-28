import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-solid'
import type { createChatSession } from '../lib/useChatSession'
import { matchInChat } from './library'
import { Round } from './controls'

export type SearchTarget = { text: string; messageId?: string }
export function Find(props: {
  chat: ReturnType<typeof createChatSession>
  target: SearchTarget; root: () => HTMLElement; active: boolean; close: () => void
}) {
  const { chat } = props
  const [value,setValue] = createSignal(props.target.text)
  const [focused,setFocused] = createSignal(props.target.messageId || '')
  const [paused,setPaused] = createSignal(false)
  let pages = 0
  const results = createMemo(() => matchInChat(chat.messages(), value()))
  const missing = createMemo(() => !!focused() && chat.hasMore() &&
    !chat.messages().some(m => m.uuid === focused()))
  const seeking = () => missing() && !paused() && !chat.olderFailed()
  const number = createMemo(() => {
    if (missing()) return -1
    const index = results().findIndex(m => m.uuid === focused())
    return index < 0 ? results().length - 1 : index
  })
  let field!: HTMLInputElement
  let selected: HTMLElement | null | undefined
  let lastQuery = ''
  // The index can point beyond the latest page. Fetch only while this
  // particular result is still selected. Bound work for stale hits.
  createEffect(() => {
    if (!props.active || !seeking() || chat.loadingMore() || chat.historyStatus() !== 'ready') return
    const timer = setTimeout(() => {
      if (pages >= 8) { setPaused(true); return }
      pages++
      chat.handleLoadMore()
    }, 0)
    onCleanup(() => clearTimeout(timer))
  })
  function earlier() {
    pages = 0
    setPaused(false)
    chat.handleLoadMore()
  }
  function move(step: number) {
    const n = results().length
    if (n) setFocused(results()[(number() + step + n) % n].uuid)
  }
  createEffect(() => {
    const msg = results()[number()]
    const query = value()
    const frame = requestAnimationFrame(() => {
      const next = msg && props.root()?.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(msg.uuid) + '"]')
      // More replies can arrive while the reader is exploring around a hit.
      if (next === selected && query === lastQuery) return
      lastQuery = query
      selected?.classList.remove('match-focus')
      selected = next
      if (selected) {
        if (!focused()) setFocused(msg.uuid)
        if (selected instanceof HTMLDetailsElement) selected.open = true
        selected.classList.add('match-focus')
        selected.scrollIntoView({ block: 'center' })
      }
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })
  onMount(() => { if (!value()) field.focus() })
  onCleanup(() => selected?.classList.remove('match-focus'))
  return <div class="within">
    <div><Search size={17} />
      <input ref={field} type="search" aria-label="Find in this chat" value={value()} placeholder="Find in chat"
        onInput={e => { setFocused(''); setValue(e.currentTarget.value) }}
        onKeyDown={e => { if (e.key === 'Enter') { move(1); field.blur() }; if (e.key === 'Escape') props.close() }}/>
      <small aria-live="polite">{number()+1}/{results().length}</small>
      <Round label="Previous match" press={() => move(-1)} disabled={missing() || results().length < 2}><ChevronUp size={19}/></Round>
      <Round label="Next match" press={() => move(1)} disabled={missing() || results().length < 2}><ChevronDown size={19}/></Round>
      <Round label="Close search" press={props.close}><X size={19}/></Round>
    </div>
    <Show when={chat.hasMore()}>
      <button class="text-btn" disabled={chat.loadingMore() || seeking()} onClick={earlier}>
        {chat.loadingMore() || seeking() ? 'Searching earlier messages…' : chat.olderFailed() ? 'Retry earlier messages' : 'Search earlier messages'}
      </button>
    </Show>
  </div>
}
