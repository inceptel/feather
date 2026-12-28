import { Show, createSignal } from 'solid-js'
import { Icon } from './Icon'
import { readClipboardMedia } from '../lib/composerUtils'

export function AttachButton(props: {
  buttonClass: string
  multiple?: boolean
  light?: boolean
  onFiles: (files: FileList | File[]) => void
  onText?: (text: string) => void
  onError?: (msg: string) => void
}) {
  const [open, setOpen] = createSignal(false)
  const [pasting, setPasting] = createSignal(false)
  let fileInputRef: HTMLInputElement | undefined

  async function pasteFromClipboard() {
    if (pasting()) return
    setPasting(true)
    try {
      const res = await readClipboardMedia()
      setOpen(false)
      if (res.files.length) {
        props.onFiles(res.files)
      } else if (res.text && props.onText) {
        props.onText(res.text)
      } else if (res.error) {
        props.onError?.(res.error)
      }
    } finally {
      setPasting(false)
    }
  }

  return (
    <div class={`attach-menu-wrap ${props.light ? 'attach-menu-light' : ''}`}>
      <input
        ref={fileInputRef}
        type="file"
        multiple={props.multiple}
        style={{ display: 'none' }}
        onChange={e => {
          if (e.currentTarget.files?.length) props.onFiles(e.currentTarget.files)
          e.currentTarget.value = ''
        }}
      />
      <button
        type="button"
        class={props.buttonClass}
        title="Attach or paste file"
        aria-label="Attach or paste files"
        aria-expanded={open()}
        onClick={() => setOpen(v => !v)}
      >
        <Icon name="plus" size={20}/>
      </button>
      <Show when={open()}>
        <div class="attach-menu-backdrop" onClick={() => setOpen(false)} />
        <div class="attach-menu" role="menu">
          <button
            type="button"
            class="attach-menu-item"
            role="menuitem"
            disabled={pasting()}
            onClick={() => void pasteFromClipboard()}
          >
            <Icon name="paste" size={17}/>{pasting() ? 'Reading clipboard…' : 'Paste from clipboard'}
          </button>
          <button
            type="button"
            class="attach-menu-item"
            role="menuitem"
            onClick={() => { setOpen(false); fileInputRef?.click() }}
          >
            <Icon name="image" size={17}/>Photo or file
          </button>
        </div>
      </Show>
    </div>
  )
}
