import { appBasePath } from './path.ts'

const ROOT_DB_NAME = 'feather-media-outbox'
const STORE = 'items'
const KINDS = new Set(['file', 'image', 'audio'])
const FILE_STATUSES = new Set(['draft', 'uploading', 'uploaded', 'failed'])
const AUDIO_STATUSES = new Set(['transcribing', 'failed', 'delivered'])
const CLAIM_TTL_MS = 10 * 60 * 1000
const claimOwner = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`

export interface MediaOutboxRecord {
  id: string
  boxId: string
  sessionId: string
  name: string
  kind: 'file' | 'image' | 'audio'
  status: string
  blob: Blob
  frame?: import('../live/frames.ts').FrameNote
  uploadedPath?: string
  transcript?: string
  draftText?: string
  selection?: import('./outgoing.ts').VoiceSelection
  autoSend?: boolean
  error?: string
  attempts?: number
  updatedAt?: number
  claimOwner?: string
  claimUntil?: number
}

export function mediaOutboxDatabaseName(
  pathname = globalThis.location?.pathname || '/',
  previous = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="feather-previous-mount"]')?.content,
): string {
  const base = appBasePath(pathname) || (previous === '/v3' ? previous : '')
  return base ? `${ROOT_DB_NAME}:${encodeURIComponent(base)}` : ROOT_DB_NAME
}

export function isTerminalMediaRecord(record: Partial<MediaOutboxRecord> | null | undefined): boolean {
  return record?.kind === 'audio' && record?.status === 'delivered'
}

function validateMediaRecord(record: MediaOutboxRecord): MediaOutboxRecord {
  const valid = record && typeof record === 'object' &&
    typeof record.id === 'string' && typeof record.boxId === 'string' &&
    typeof record.sessionId === 'string' && typeof record.name === 'string' &&
    KINDS.has(record.kind) && record.blob instanceof Blob &&
    (record.kind === 'audio' ? AUDIO_STATUSES : FILE_STATUSES).has(record.status)
  if (!valid) throw new Error('Invalid media recovery record')
  return record
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'))
  })
}

let databasePromise: Promise<IDBDatabase> | null = null

function openMediaOutbox(): Promise<IDBDatabase> {
  if (!globalThis.indexedDB) return Promise.reject(new Error('IndexedDB is unavailable'))
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(mediaOutboxDatabaseName(), 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' })
      store.createIndex('scope', ['boxId', 'sessionId'])
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); databasePromise = null }
      db.onclose = () => { databasePromise = null }
      resolve(db)
    }
    request.onerror = () => {
      databasePromise = null
      reject(request.error || new Error('Could not open media recovery storage'))
    }
  })
  return databasePromise
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>, retryClosed = true): Promise<T> {
  const db = await openMediaOutbox()
  let tx: IDBTransaction
  try {
    tx = db.transaction(STORE, mode)
  } catch (error: any) {
    if (retryClosed && error?.name === 'InvalidStateError') {
      databasePromise = null
      return withStore(mode, run, false)
    }
    throw error
  }
  const result = await run(tx.objectStore(STORE))
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
  })
  return result
}

// Some WebKit storage modes support IndexedDB, but reject native Blob
// records. Keep bytes and MIME type there, reconstructing a Blob on read.
// Use the original storage format everywhere else, including older drafts.
type StoredRecord = Omit<MediaOutboxRecord, 'blob'> & {blob: Blob | ArrayBuffer; mime?: string}
function unpack(record: StoredRecord) {
  const blob = record.blob instanceof ArrayBuffer ? new Blob([record.blob], {type:record.mime}) : record.blob
  return validateMediaRecord({...record, blob})
}

let needsBytes = false
const saving = new Map<string, Promise<IDBValidKey>>()

export function putMediaRecord(record: MediaOutboxRecord, replace: string[] = []): Promise<IDBValidKey> {
  const next = validateMediaRecord({ ...record, updatedAt: Date.now() })
  const before = [record.id, ...replace].flatMap(id => saving.get(id) || [])
  async function save() {
    if (before.length) await Promise.allSettled(before)
    // Commit a new frame and remove its predecessors in the same transaction.
    function put(value: StoredRecord) {
      return withStore('readwrite', async store => {
        const key = await requestResult(store.put(value))
        for (const id of replace) if (id !== key) await requestResult(store.delete(id))
        return key
      })
    }
    if (!needsBytes) {
      try { return await put(next) }
      catch (error: any) {
        if (error?.name !== 'UnknownError' || !/blob|file/i.test(error.message)) throw error
        needsBytes = true
      }
    }
    return put({...next, blob:await next.blob.arrayBuffer(), mime:next.blob.type})
  }
  // An immediate Remove or Send must not race the asynchronous conversion.
  const promise = save().finally(() => { if (saving.get(next.id) === promise) saving.delete(next.id) })
  saving.set(next.id, promise)
  return promise
}

export async function patchMediaRecord(id: string, patch: Partial<MediaOutboxRecord>): Promise<MediaOutboxRecord | null> {
  if (saving.has(id)) await Promise.allSettled([saving.get(id)])
  return withStore('readwrite', async store => {
    const current = await requestResult<StoredRecord | undefined>(store.get(id))
    if (!current) return null
    const next = { ...current, ...patch, id, updatedAt: Date.now() }
    const result = unpack(next)
    await requestResult(store.put(next))
    return result
  })
}

export async function deleteMediaRecord(id: string): Promise<undefined> {
  if (saving.has(id)) await Promise.allSettled([saving.get(id)])
  return withStore('readwrite', store => requestResult(store.delete(id)))
}

export async function listMediaRecords(boxId: string, sessionId: string): Promise<MediaOutboxRecord[]> {
  if (saving.size) await Promise.allSettled(saving.values())
  return withStore('readonly', async store => {
    const records = await requestResult<StoredRecord[]>(store.index('scope').getAll([boxId, sessionId]))
    return records.map(unpack)
  })
}

function getMediaRecord(id: string): Promise<MediaOutboxRecord | undefined> {
  return withStore('readonly', async store => {
    const record = await requestResult<StoredRecord | undefined>(store.get(id))
    return record && unpack(record)
  })
}

async function acquireFallbackClaim(id: string): Promise<boolean> {
  return withStore('readwrite', async store => {
    const current = await requestResult<StoredRecord | undefined>(store.get(id))
    if (!current) return true
    if (isTerminalMediaRecord(unpack(current))) return false
    const now = Date.now()
    if (current.claimOwner && current.claimOwner !== claimOwner && Number(current.claimUntil) > now) return false
    await requestResult(store.put({ ...current, claimOwner, claimUntil: now + CLAIM_TTL_MS, updatedAt: now }))
    return true
  })
}

async function releaseFallbackClaim(id: string): Promise<void> {
  return withStore('readwrite', async store => {
    const current = await requestResult<StoredRecord | undefined>(store.get(id))
    if (!current || current.claimOwner !== claimOwner) return
    const { claimOwner: _owner, claimUntil: _until, ...next } = current
    await requestResult(store.put({ ...next, updatedAt: Date.now() }))
  })
}

export async function withMediaRecordClaim<T>(id: string, operation: () => Promise<T>): Promise<T | undefined> {
  const locks = (globalThis.navigator as any)?.locks
  if (locks?.request) {
    return locks.request(`${mediaOutboxDatabaseName()}:${id}`, { mode: 'exclusive', ifAvailable: true }, async (lock: unknown) => {
      if (!lock) return undefined
      const current = await getMediaRecord(id)
      if (isTerminalMediaRecord(current)) return undefined
      return operation()
    })
  }
  if (!await acquireFallbackClaim(id)) return undefined
  try { return await operation() }
  finally { await releaseFallbackClaim(id).catch(() => {}) }
}
