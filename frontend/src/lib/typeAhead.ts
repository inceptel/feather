// Keeps keys typed while a new chat is being created, then hands them to that chat's draft.
// Without this, keys typed between "New chat" and the composer mount are lost.

export const draftKey = (sessionId: string) => `feather3-draft-${sessionId}`

export interface KeyLike { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }
export interface DraftStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

export function isEditableFocused(doc: Document = document): boolean {
  const el = doc.activeElement as HTMLElement | null
  return Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable || el.closest('.terminal-host')))
}

export function createTypeAhead() {
  let buffer = ''
  return {
    // Returns true when the key was taken (the caller should preventDefault).
    capture(e: KeyLike, editableFocused: boolean): boolean {
      if (editableFocused || e.metaKey || e.ctrlKey || e.altKey) return false
      if (e.key === 'Backspace') { buffer = buffer.slice(0, -1); return true }
      if (e.key.length !== 1) return false
      buffer += e.key
      return true
    },
    // Appends the buffered keys to the draft of `sessionId` and empties the buffer.
    flushTo(sessionId: string, store: DraftStore = localStorage): string {
      const typed = buffer
      buffer = ''
      if (typed) store.setItem(draftKey(sessionId), (store.getItem(draftKey(sessionId)) || '') + typed)
      return typed
    },
    reset() { buffer = '' },
    peek: () => buffer,
  }
}
