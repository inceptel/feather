import { Show, createSignal, createEffect, onCleanup } from 'solid-js'

export interface ModalSpec {
  title: string
  message?: string
  placeholder?: string
  initialValue?: string
  confirmLabel?: string
  danger?: boolean
  kind: 'confirm' | 'prompt'
  resolve: (value: any) => void
}

export function Modal(props: { spec: ModalSpec | null; onClose: () => void }) {
  const [val, setVal] = createSignal('')
  createEffect(() => {
    if (!props.spec) return
    setVal(props.spec.initialValue || '')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); cancel() }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => window.removeEventListener('keydown', onKey))
  })

  function submit() {
    const s = props.spec
    if (!s) return
    s.resolve(s.kind === 'prompt' ? val() : true)
    props.onClose()
  }

  function cancel() {
    const s = props.spec
    if (!s) return
    s.resolve(s.kind === 'prompt' ? null : false)
    props.onClose()
  }

  return (
    <Show when={props.spec}>{(s) => (
      <div class="modal-backdrop" onClick={cancel}>
        <div class="modal-box" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
          <strong>{s().title}</strong>
          <Show when={s().message}><p style={{ margin: '0', color: 'var(--text-secondary)', 'font-size': '13px', 'white-space': 'pre-wrap' }}>{s().message}</p></Show>
          <Show when={s().kind === 'prompt'}>
            <input
              class="search-input"
              value={val()}
              placeholder={s().placeholder || ''}
              onInput={e => setVal(e.currentTarget.value)}
              onKeyDown={e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') cancel() }}
              ref={el => setTimeout(() => { el.focus(); el.select() }, 0)}
            />
          </Show>
          <div class="modal-actions">
            <button class="btn" onClick={cancel}>Cancel</button>
            <button class={`btn ${s().danger ? 'btn-danger' : 'btn-primary'}`} onClick={submit}>{s().confirmLabel || 'OK'}</button>
          </div>
        </div>
      </div>
    )}</Show>
  )
}
