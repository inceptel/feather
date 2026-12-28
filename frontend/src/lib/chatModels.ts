import { createEffect, createSignal, onCleanup, type Accessor } from 'solid-js'
import { fetchChatModels, type ChatModel, type SessionItem } from '../api'
import { sessionPattern } from './navigation'

// Only the open chat's header needs a model. Never hold up its history.
export function createChatModel(
  session: Accessor<SessionItem | null | undefined>, selected: Accessor<string | null>,
  tab: Accessor<string>, paused?: Accessor<boolean>,
) {
  const [value, setValue] = createSignal<{ id: string; model?: ChatModel }>()
  const [visible, setVisible] = createSignal(!document.hidden)
  const visibility = () => setVisible(!document.hidden)
  document.addEventListener('visibilitychange', visibility)
  onCleanup(() => document.removeEventListener('visibilitychange', visibility))

  createEffect(() => {
    const id = selected()
    if (!id || !sessionPattern.test(id)) { setValue(undefined); return }
    if (paused?.() || !visible() || tab() === 'read') return
    const s = session()
    // A terminal can change models without sending a message. A new chat
    // may still be starting before it appears in the directory.
    const watch = !s || s.hasTmux || s.isActive
    let disposed = false
    let active: AbortController | undefined
    const update = async () => {
      const ac = active = new AbortController()
      const timeout = setTimeout(() => ac.abort(), 4500)
      try {
        const { models } = await fetchChatModels([id], ac.signal)
        if (!disposed && !ac.signal.aborted && models) setValue({ id, model: models[id] })
      } catch (e) {
        if (!disposed) console.warn('[models] refresh unavailable', e)
      } finally {
        clearTimeout(timeout)
        if (!disposed && watch) timer = setTimeout(update, 10_000)
      }
    }
    let timer = setTimeout(update, s ? 35 : 200)
    onCleanup(() => { disposed = true; clearTimeout(timer); active?.abort() })
  })
  return () => value()?.id === selected() ? value()?.model : undefined
}
