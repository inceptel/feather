import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { enhanceMarkdownDom, renderMarkdown } from '../lib/markdown'
import { Icon } from './Icon'

export function createTableView(onClick?: (event: MouseEvent) => void) {
  const [table, setTable] = createSignal<{ html: string; trigger: HTMLButtonElement }>()
  let closeButton!: HTMLButtonElement
  function close() {
    const trigger = table()?.trigger
    setTable(undefined)
    queueMicrotask(() => trigger?.focus())
  }
  createEffect(() => {
    if (!table()) return
    queueMicrotask(() => closeButton.focus())
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', escape, true)
    onCleanup(() => window.removeEventListener('keydown', escape, true))
  })
  const Dialog = () => <Show when={table()}>{modal =>
    <div class="md-table-modal" role="dialog" aria-modal="true" aria-label="Expanded table">
      <div class="md-table-modal-bar">
        <span>Table</span>
        <button ref={closeButton} class="btn btn-ghost" aria-label="Close expanded table" onClick={close}>
          <Icon name="close" size={19}/>
        </button>
      </div>
      <div class="md-table-modal-body" onClick={onClick} innerHTML={modal().html}/>
    </div>
  }</Show>
  return { Dialog, expand: (html: string, trigger: HTMLButtonElement) => setTable({ html, trigger }) }
}

export function MarkdownPreview(props: { text: string }) {
  const table = createTableView()
  let root!: HTMLDivElement
  createEffect(() => {
    if (renderMarkdown(props.text) === undefined) return
    queueMicrotask(() => enhanceMarkdownDom(root, table.expand))
  })
  return <>
    <div ref={root}><div class="markdown" innerHTML={renderMarkdown(props.text)}/></div>
    <table.Dialog/>
  </>
}
