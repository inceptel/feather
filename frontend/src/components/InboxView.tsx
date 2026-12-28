import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { Search, X } from 'lucide-solid'
import { Count, Icon } from './Icon'
import { FeatherMark } from './FeatherMark'
import { createPresence } from '../lib/presence'
import { bulkMarkInbox, markInbox, type InboxCard, type InboxPatch, type SessionItem } from '../api'
import { glide } from '../lib/glide'
import { createInboxClock } from '../lib/inboxClock'
import type { Mailbox } from '../lib/inboxMailbox'
import {
  filterInboxCards, formatElapsedDuration, isEditableTarget, previewLine, snoozeLabel, type InboxFilter,
} from '../lib/inboxTriage'
import type { ChatIcon } from '../mobile/chatIcons'
import { shortTime, titleFor } from '../mobile/library'
import { LibraryRow } from './LibraryRow'
import { InboxSnoozeModal } from './InboxSnoozeModal'
import { InboxSwipeRow } from './InboxSwipeRow'

const folders = { inbox: 'Inbox', snoozed: 'Snoozed', archive: 'Archive' }
const symbols = { inbox: 'inbox', snoozed: 'alarm', archive: 'archive' } as const
const empty = {
  inbox: { icon: 'check', title: 'You’re at Inbox Zero' },
  snoozed: { icon: 'moon', title: 'Nothing snoozed' },
  archive: { icon: 'archive', title: 'No archived items' },
} as const

export function InboxView(props: {
  model: Mailbox
  sessions: SessionItem[]
  icon: (id: string, title: string) => ChatIcon
  phone?: boolean
  onOpenChat: (id: string) => void
}) {
  const box = props.model
  const [expanded, setExpanded] = createSignal('')
  const [snooze, setSnooze] = createSignal<InboxCard>()
  const sheet = createPresence(() => !!snooze())
  const last = createMemo<InboxCard | undefined>(previous => snooze() || previous)
  const [notice, setNotice] = createSignal<{ text: string; undo?: () => Promise<unknown> }>()
  const sessions = createMemo(() => new Map(props.sessions.map(s => [s.id, s])))
  const session = (card: InboxCard) => card.sessionId ? sessions().get(card.sessionId) : undefined
  const title = (card: InboxCard) => titleFor(session(card), card.chatTitle || card.headline)
  const visible = createMemo(() => {
    const list = filterInboxCards(box.cards, box.filter())
    const query = box.query().trim().toLowerCase()
    return query ? list.filter(c => [title(c), c.headline, c.summary, c.question, c.rawText]
      .some(text => text?.toLowerCase().includes(query))) : list
  })
  const snoozed = createMemo(() => filterInboxCards(box.cards, 'snoozed').length)
  const active = () => box.filter() === 'inbox'
  const questions = createMemo(() => active() ? visible().filter(c => c.kind === 'needs_you') : [])
  const updates = createMemo(() => active() ? visible().filter(c => c.kind !== 'needs_you') : visible())
  const ordered = createMemo(() => [...questions(), ...updates()])
  const now = createInboxClock(() => visible().some(c => c.liveActivity?.working))
  let tabs!: HTMLDivElement, list!: HTMLDivElement, search!: HTMLInputElement
  let timer: ReturnType<typeof setTimeout>
  glide(() => tabs, '[aria-selected="true"]')

  function reset() {
    list.scrollTop = box.scroll = 0
    setExpanded('')
  }

  function toast(text: string, undo?: () => Promise<unknown>) {
    clearTimeout(timer)
    setNotice({ text, undo })
    timer = setTimeout(() => setNotice(), 7000)
  }

  async function change(action: () => Promise<unknown>) {
    try {
      await action()
      await box.refresh()
    } catch (e) {
      console.warn('[inbox] update failed', e)
      toast('Couldn’t update the Inbox. Try again.')
    }
  }

  function update(card: InboxCard, patch: InboxPatch, text: string) {
    const { id, archived, snoozedUntil, unread } = card
    void change(async () => {
      await markInbox(id, patch)
      toast(text, () => markInbox(id, { archived, snoozedUntil: snoozedUntil || null, unread }))
    })
  }
  function archive(card: InboxCard) {
    update(card, { archived: !card.archived }, card.archived ? 'Restored to Inbox' : 'Archived')
  }
  function archiveUpdates() {
    const unread = new Set(updates().filter(c => c.unread).map(c => c.id))
    void change(async () => {
      const { ids } = await bulkMarkInbox({ scope: 'updates', patch: { archived: true } })
      if (!ids.length) return
      toast(ids.length === 1 ? 'Archived 1 update' : 'Archived ' + ids.length + ' updates', () =>
        Promise.all([true, false].map(wasUnread => {
          const group = ids.filter(id => unread.has(id) === wasUnread)
          return group.length && bulkMarkInbox({ ids: group, patch: { archived: false, unread: wasUnread } })
        })))
    })
  }

  function undo() {
    const action = notice()?.undo
    if (!action) return
    setNotice()
    void change(action)
  }

  function row(card: InboxCard) {
    const open = () => expanded() === card.id
    function expand() {
      setExpanded(open() ? '' : card.id)
      if (open() && !card.sessionId && card.unread) void change(() => markInbox(card.id, { unread: false }))
    }
    function visit() {
      if (!card.sessionId) return expand()
      box.scroll = list.scrollTop
      props.onOpenChat(card.sessionId)
    }
    return <InboxSwipeRow card={card} expanded={open()} expand={expand}
      archive={() => archive(card)} snooze={() => setSnooze(card)}>
      <LibraryRow id={card.sessionId} title={title(card)} icon={props.icon(card.sessionId || card.id, title(card))}
        agent={session(card)?.agent || card.agent} live={session(card)?.hasTmux || session(card)?.isActive || card.liveActivity?.working}
        unread={card.unread} open={visit} expanded={open()}
        age={card.snoozedUntil ? snoozeLabel(card.snoozedUntil, now()) : shortTime(card.updatedAt || card.createdAt || 0, now())}>
        <small>
          <Show when={card.liveActivity?.working}>
            <span class="mint" data-testid="row-working-pill">Working {formatElapsedDuration(card.liveActivity?.since, now())}</span><i/>
          </Show>
          <span classList={{ 'question-preview': card.kind === 'needs_you' }}>{previewLine(card) || card.headline}</span>
        </small>
      </LibraryRow>
    </InboxSwipeRow>
  }

  onMount(() => {
    list.scrollTop = box.scroll
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isEditableTarget(e.target) ||
          list.closest('[hidden]') || document.querySelector('dialog[open], [aria-modal="true"]')) return
      if (e.key === 'z' && notice()?.undo) { e.preventDefault(); undo(); return }
      if (!['ArrowDown', 'j', 'ArrowUp', 'k', 's', 'e', 'o'].includes(e.key)) return
      const rows = [...list.querySelectorAll<HTMLElement>('.hit-row')]
      const target = document.activeElement?.closest('[data-card-id]')?.querySelector<HTMLElement>('.hit-row')
      if (!rows.length || (!target && document.activeElement !== document.body)) return
      const index = target ? rows.indexOf(target) : 0
      const card = ordered()[index]
      if (!card) return
      e.preventDefault()
      if (e.key === 'e') archive(card)
      else if (e.key === 's' && !card.archived) setSnooze(card)
      else if (e.key === 'o') rows[index].click()
      else if (e.key === 'j' || e.key === 'ArrowDown') rows[Math.min(index + 1, rows.length - 1)].focus()
      else if (e.key === 'k' || e.key === 'ArrowUp') rows[Math.max(0, index - 1)].focus()
    }
    window.addEventListener('keydown', keys)
    onCleanup(() => {
      clearTimeout(timer)
      window.removeEventListener('keydown', keys)
    })
  })

  return <section class="mailbox" aria-label="Inbox">
    <header class="mailbox-head">
      <Show when={props.phone}><div class="brand"><h1>Inbox</h1></div></Show>
      <label class="find-field"><Search size={20}/>
        <input ref={search} type="search" aria-label="Search Inbox" placeholder="Search Inbox" value={box.query()}
          onInput={e => { box.setQuery(e.currentTarget.value); reset() }}/>
        <Show when={box.query()}>
          <button aria-label="Clear search" onClick={() => { box.setQuery(''); reset(); search.focus() }}><X size={18}/></button>
        </Show>
      </label>
      <div class="mailbox-tabs" role="tablist" aria-label="Mailboxes" ref={tabs}>
        <For each={Object.keys(folders) as InboxFilter[]}>{key =>
          <button role="tab" aria-label={folders[key]} aria-selected={box.filter() === key} onClick={() => { box.select(key); reset() }}>
            <Icon name={symbols[key]}/>{folders[key]}
            <Show when={key === 'inbox' ? box.count() : key === 'snoozed' ? snoozed() : 0}>{n => <Count n={n()}/>}</Show>
          </button>
        }</For>
      </div>
    </header>
    <div class="mailbox-list" role="tabpanel" aria-label={folders[box.filter()]} ref={list} onScroll={() => { box.scroll = list.scrollTop }}>
      <Show when={box.error()}><p role="alert">{box.error()} <button class="btn" onClick={() => void box.refresh()}>Retry</button></p></Show>
      <Show when={box.loaded()}>
        <Show when={questions().length}>
          <div class="mailbox-heading"><h2>Needs you</h2></div>
          <For each={questions()}>{row}</For>
        </Show>
        <Show when={active() && updates().length}>
          <div class="mailbox-heading">
            <h2>Updates</h2>
            <Show when={!box.query().trim()}><button onClick={archiveUpdates}>Archive all updates</button></Show>
          </div>
        </Show>
        <For each={updates()}>{row}</For>
        <Show when={!visible().length && !box.error()}>
          <Show when={!box.query()} fallback={<p class="empty-line">No matching items.</p>}>
            <div class="mailbox-empty">
              <div class={'zero-art zero-' + empty[box.filter()].icon} aria-hidden="true">
                <i/><i/><span><Icon name={empty[box.filter()].icon} size={42}/></span><FeatherMark size={34}/>
              </div>
              <strong>{empty[box.filter()].title}</strong>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
    <Show when={sheet.shown() && last()} keyed>{card =>
      <InboxSnoozeModal closing={sheet.closing()} title={title(card)} onClose={() => setSnooze()} onPick={until => {
        setSnooze()
        update(card, { snoozedUntil: until }, 'Snoozed')
      }}/>
    }</Show>
    <Show when={notice()}>{message =>
      <div class="inbox-toast" role="status">{message().text}
        <Show when={message().undo}><button onClick={undo}><Icon name="undo"/> Undo</button></Show>
      </div>
    }</Show>
  </section>
}
