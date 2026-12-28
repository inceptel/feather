import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js'
import type { AgentInfo } from '../api'
import { splitAgentLabel } from '../lib/agentLabel'
import { AgentIcon } from './AgentIcon'

const CLOSE_MS = 150

export function NewChatButton(props: { agents: AgentInfo[]; creating: boolean; onOpen: () => void; onPick: (id: string) => void }) {
  const [open, setOpen] = createSignal(false)
  const [closing, setClosing] = createSignal(false)
  let root!: HTMLDivElement, button!: HTMLButtonElement
  let timer: ReturnType<typeof setTimeout> | undefined

  function show() {
    clearTimeout(timer)
    props.onOpen()
    setClosing(false); setOpen(true)
  }
  function hide(refocus = false) {
    if (!open() || closing()) return
    setClosing(true)
    timer = setTimeout(() => { setOpen(false); setClosing(false) }, CLOSE_MS)
    if (refocus) button.focus()
  }
  const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.ai-row')]
  function onKeyDown(e: KeyboardEvent) {
    if (!open() || closing()) return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(true); return }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const list = rows(), at = list.indexOf(document.activeElement as HTMLButtonElement)
    list[(at < 0 ? (step > 0 ? 0 : list.length - 1) : at + step + list.length) % list.length]?.focus()
  }
  createEffect(() => {
    if (!open()) return
    const outside = (e: PointerEvent) => { if (!root.contains(e.target as Node)) hide() }
    document.addEventListener('pointerdown', outside, true)
    onCleanup(() => document.removeEventListener('pointerdown', outside, true))
  })
  onCleanup(() => clearTimeout(timer))

  return <div class="new-chat" ref={root} onKeyDown={onKeyDown}>
    <button type="button" class="codex-shortcut" title="Start a Codex chat" aria-label="Start a Codex chat"
      disabled={props.creating} onClick={() => { hide(); props.onPick('codex') }}>
      <AgentIcon label="Codex"/>
    </button>
    <button ref={button} type="button" class="new-btn" title="Start a new chat" aria-haspopup="menu" aria-expanded={open() && !closing()}
      disabled={props.creating} onClick={() => open() && !closing() ? hide() : show()}>{props.creating ? 'Starting' : 'New'}</button>
    <Show when={open()}>
      <div class="new-menu" inert={closing()} classList={{ closing: closing() }} role="menu" aria-label="Start a chat with">
        <For each={props.agents.filter(a => a.available)} fallback={<p class="new-empty">No agents available.</p>}>{a => {
          const label = () => splitAgentLabel(a.label)
          return <button type="button" role="menuitem" disabled={props.creating || closing()} class="ai-row" onClick={() => { hide(); props.onPick(a.id) }}>
            <AgentIcon label={a.label}/>
            <span class="ai-name">{label().name}</span>
            <Show when={label().version}><span class="ai-version">{label().version}</span></Show>
          </button>
        }}</For>
      </div>
    </Show>
  </div>
}
