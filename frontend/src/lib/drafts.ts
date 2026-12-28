import { createStore } from 'solid-js/store'
import { mountPrefix } from './path.ts'
import { draftKey } from './typeAhead.ts'

let warned = false
export function warnStorage(_error: unknown) {
  if (!warned) console.warn('[composer] local drafts or media unavailable')
  warned = true
}

export function readDraft(id: string) {
  try { return localStorage.getItem(draftKey(id)) || '' }
  catch (error) { warnStorage(error); return '' }
}
// The desktop list stays mounted while a draft changes here or in a second tab.
// Track only whether a draft exists, not its contents or every keystroke.
const [drafts, setDraft] = createStore<Record<string, boolean>>({})
export const hasDraft = (id: string) => drafts[id] ?? !!readDraft(id).trim()
if (typeof window !== 'undefined') window.addEventListener('storage', e => {
  const prefix = draftKey('')
  if (e.key?.startsWith(prefix)) setDraft(e.key.slice(prefix.length), !!e.newValue?.trim())
})

export function writeDraft(id: string, value: string) {
  try {
    if (value) localStorage.setItem(draftKey(id), value)
    else localStorage.removeItem(draftKey(id))
    setDraft(id, !!value.trim())
    return true
  } catch (error) { warnStorage(error); return false }
}

// A different tab or remounted composer can edit a draft during an upload.
export function clearSentDraft(id: string, sent: string) {
  if (readDraft(id) === sent) writeDraft(id,'')
}

// The existing server receipt is keyed by a message ID. Keep that ID across
// reloads until we get a real acknowledgement, without saving a second copy
// of the text. A different payload always receives a different ID.
export async function deliveryAttempt(id: string, payload: string, fallback: string) {
  const key = 'feather.delivery.' + (mountPrefix() ? mountPrefix() + '.' : '') + id
  try {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload)))
    const digest = Array.from(hash, n => n.toString(16).padStart(2,'0')).join('')
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    const messageId = saved?.digest === digest && typeof saved.id === 'string' && Date.now() - saved.at < 86400000
      ? saved.id : fallback
    const receipt = JSON.stringify({ digest, id: messageId, at: Date.now() })
    localStorage.setItem(key,receipt)
    return {
      messageId,
      confirmed() {
        try {
          if (localStorage.getItem(key) === receipt) localStorage.removeItem(key)
        } catch (error) { warnStorage(error) }
      },
    }
  } catch (error) {
    warnStorage(error)
    return { messageId: fallback, confirmed() {} }
  }
}
