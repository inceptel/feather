import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { SHIPPED_FONTS } from '../lib/fontFiles'
import { DEFAULT_FONT, DEVICE_FONTS, canListFonts, chooseFont, findFont, fontName, fontStack, listInstalledFonts, loadFont, onDevice, type FontChoice, type FontKind } from '../lib/fonts'
import { Icon } from './Icon'

const GROUPS: Array<[FontKind, string]> = [['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Monospaced'], ['display', 'Display and handwriting'], ['custom', 'On this device']]

function FontRow(props: { font: FontChoice }) {
  let row!: HTMLButtonElement
  // Only rows that scroll into view download their preview.
  onMount(() => {
    if (!props.font.url) return
    const seen = new IntersectionObserver(hits => { if (hits.some(h => h.isIntersecting)) { seen.disconnect(); void loadFont(props.font) } }, { rootMargin: '120px' })
    seen.observe(row)
    onCleanup(() => seen.disconnect())
  })
  const on = () => fontName() === props.font.name
  return <button ref={row} type="button" class="font-row" role="radio" aria-checked={on()} onClick={() => chooseFont(props.font.name)}>
    <span class="font-sample" aria-hidden="true" style={{ 'font-family': fontStack(props.font) }}>Ag</span>
    <span class="font-name" style={{ 'font-family': fontStack(props.font) }}>{props.font.name}</span>
    <Show when={props.font.name === DEFAULT_FONT}><small>Default</small></Show>
    <Show when={on()}><Icon name="check" size={18}/></Show>
  </button>
}

export function FontPicker() {
  const [query, setQuery] = createSignal('')
  const [extra, setExtra] = createSignal<string[]>([])
  const [note, setNote] = createSignal('')
  const base = [...DEVICE_FONTS.filter(f => f.name === DEFAULT_FONT || f.name === 'New York' || onDevice(f)), ...SHIPPED_FONTS]
  const all = createMemo(() => {
    const known = new Set(base.map(f => f.name.toLowerCase()))
    const mine = findFont(fontName())
    const added = [...(known.has(mine.name.toLowerCase()) ? [] : [mine.name]), ...extra()].filter(n => !known.has(n.toLowerCase()))
    return [...base, ...[...new Set(added)].map(name => ({ name, kind: 'custom' as const }))]
  })
  const words = () => query().trim().toLowerCase()
  const shown = createMemo(() => all().filter(f => f.name.toLowerCase().includes(words())))
  const typed = () => words() && !all().some(f => f.name.toLowerCase() === words()) && onDevice({ name: query().trim(), kind: 'custom' })

  async function listAll() {
    try {
      const found = await listInstalledFonts()
      setExtra(found)
      setNote(found.length ? '' : 'Your browser didn’t share any fonts.')
    } catch (error) {
      console.warn('[fonts] list unavailable', error)
      setNote('Your browser didn’t allow that. You can still type a font’s name.')
    }
  }

  return <div class="font-picker">
    <label class="font-find"><Icon name="search" size={17}/>
      <input type="search" placeholder="Search or type any font" aria-label="Search fonts" value={query()} onInput={e => setQuery(e.currentTarget.value)}/>
    </label>
    <div class="font-list" role="radiogroup" aria-label="Font">
      <Show when={typed()}><FontRow font={{ name: query().trim(), kind: 'custom' }}/></Show>
      <For each={GROUPS}>{([kind, title]) => {
        const rows = createMemo(() => shown().filter(f => f.kind === kind))
        return <Show when={rows().length}><h3>{title}</h3><For each={rows()}>{f => <FontRow font={f}/>}</For></Show>
      }}</For>
      <Show when={!shown().length && !typed()}><p class="font-note">No font called “{query().trim()}” on this device.</p></Show>
    </div>
    <Show when={note()}><p class="font-note" role="status">{note()}</p></Show>
    <Show when={canListFonts() && !extra().length}>
      <button type="button" class="btn font-all" onClick={() => void listAll()}><Icon name="font"/>Show every font on this computer</button>
    </Show>
  </div>
}

export function FontDialog(props: { open: boolean; onClose: () => void }) {
  return <Show when={props.open}>
    <div class="modal-backdrop" onClick={props.onClose} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); props.onClose() } }}>
      <div class="modal-box font-dialog" role="dialog" aria-modal="true" aria-label="Choose a font" onClick={e => e.stopPropagation()}>
        <header><strong>Font</strong>
          <button type="button" class="btn btn-icon btn-ghost" aria-label="Close fonts" ref={el => queueMicrotask(() => el.focus())} onClick={props.onClose}><Icon name="close" size={18}/></button></header>
        <FontPicker/>
      </div>
    </div>
  </Show>
}
