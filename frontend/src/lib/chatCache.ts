import type { ChatMessage } from '../api'

export interface CachedChatSnapshot {
  messages: ChatMessage[]
  hasMore: boolean
  nextBefore: number
  cursor: number
  cachedAt: number
}

export interface StorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem?: (key: string) => void
}

const STORAGE_KEY = 'feather3-chat-cache-v1'
const MAX_CHATS = 20
const MAX_PERSISTED_MESSAGES = 60

function trimForStorage(snap: CachedChatSnapshot): CachedChatSnapshot {
  const msgs = snap.messages.length > MAX_PERSISTED_MESSAGES
    ? snap.messages.slice(-MAX_PERSISTED_MESSAGES)
    : snap.messages
  return {
    messages: msgs,
    hasMore: snap.hasMore || snap.messages.length > msgs.length,
    nextBefore: snap.nextBefore,
    cursor: snap.cursor,
    cachedAt: snap.cachedAt,
  }
}

export function createChatSnapshotCache(storage?: StorageLike | null) {
  const mem = new Map<string, CachedChatSnapshot>()
  let preview: { id:string; snap:CachedChatSnapshot } | undefined

  function hydrate() {
    if (!storage) return
    try {
      const raw = storage.getItem(STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      for (const [id, entry] of Object.entries(parsed as Record<string, any>)) {
        if (!entry || !Array.isArray(entry.messages)) continue
        mem.set(id, {
          messages: entry.messages,
          hasMore: Boolean(entry.hasMore),
          nextBefore: Number(entry.nextBefore) || 0,
          cursor: Number(entry.cursor) || 0,
          cachedAt: Number(entry.cachedAt) || 0,
        })
      }
    } catch (err) {
      console.warn('[chat-cache] hydrate failed:', err)
    }
  }

  function persist() {
    if (!storage) return
    const entries = [...mem.entries()].slice(-MAX_CHATS)
    const obj: Record<string, CachedChatSnapshot> = {}
    for (const [id, snap] of entries) obj[id] = trimForStorage(snap)
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(obj))
    } catch {
      // Quota exceeded: fall back to storing only the 5 most recent chats.
      try {
        const tiny: Record<string, CachedChatSnapshot> = {}
        for (const [id, snap] of entries.slice(-5)) tiny[id] = trimForStorage(snap)
        storage.setItem(STORAGE_KEY, JSON.stringify(tiny))
      } catch (err) {
        console.warn('[chat-cache] persist skipped:', err)
      }
    }
  }

  hydrate()

  return {
    // One opening can show a prefetched page while the regular history
    // and stream connect. A speculative page never writes browser storage.
    prime(id:string, snap:CachedChatSnapshot) {
      const offer=preview={id,snap}
      queueMicrotask(()=>{ if (preview===offer) preview=undefined })
    },
    get(sessionId: string): CachedChatSnapshot | null {
      const hit = mem.get(sessionId)
      if (preview?.id===sessionId && (!hit || preview.snap.cursor>hit.cursor)) return preview.snap
      if (!hit) return null
      // Refresh LRU position
      mem.delete(sessionId)
      mem.set(sessionId, hit)
      return hit
    },
    set(sessionId: string, snap: CachedChatSnapshot) {
      if (!sessionId) return
      mem.delete(sessionId)
      mem.set(sessionId, snap)
      while (mem.size > MAX_CHATS) {
        const oldest = mem.keys().next().value
        if (oldest === undefined) break
        mem.delete(oldest)
      }
      persist()
    },
    delete(sessionId: string) {
      if (mem.delete(sessionId)) persist()
    },
    size() {
      return mem.size
    },
  }
}

const defaultStorage = typeof window !== 'undefined' ? window.localStorage : null
export const chatSnapshotCache = createChatSnapshotCache(defaultStorage)
