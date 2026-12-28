import { createSignal, onCleanup, onMount, untrack } from 'solid-js'
import { blankWorkspace, compactWorkspace, parseWorkspace, persistable, type Workspace } from '../mobile/workspace'

// Keep read markers in the existing workspace when switching layouts.
const STORAGE = 'feather.mobile.workspace.1'

export function createWorkspace(notify?: (text: string) => void) {
  function read() {
    try { return parseWorkspace(localStorage.getItem(STORAGE)) }
    catch (error) {
      console.warn('[workspace] cannot load saved tabs', error)
      notify?.('Saved tabs couldn’t be read on this device.')
      return blankWorkspace()
    }
  }
  const [ws, setWs] = createSignal<Workspace>(read())
  let failed = false

  function update(fn: (old: Workspace) => Workspace) {
    // Sync other windows via storage events. Keep temporary, signed URLs
    // only in this window.
    const current = untrack(ws)
    const next = fn(current)
    if (next === current) return
    setWs(next)
    try { localStorage.setItem(STORAGE, JSON.stringify(compactWorkspace(next))) }
    catch (error) {
      if (!failed) {
        console.warn('[workspace] unable to save', error)
        notify?.('Tab changes only last until you close this window.')
      }
      failed = true
    }
  }

  function markSeen(id: string, stamp: number) {
    if (!stamp || untrack(ws).seen[id] >= stamp) return
    update(v => ({ ...v, seen: { ...v.seen, [id]: stamp } }))
  }
  onMount(() => {
    const storage = (e: StorageEvent) => {
      if (e.key !== STORAGE || failed) return
      const next = read()
      for (const g of ws().groups) {
        const ephemeral = g.tabs.filter(t => !persistable(t))
        if (!ephemeral.length) continue
        const saved = next.groups.find(x => x.id === g.id)
        if (saved) saved.tabs.push(...ephemeral)
        else next.groups.push({ ...g, tabs: ephemeral })
      }
      setWs(next)
    }
    window.addEventListener('storage', storage)
    onCleanup(() => window.removeEventListener('storage', storage))
  })
  return { ws, update, markSeen }
}
