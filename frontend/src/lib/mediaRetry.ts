export const MEDIA_ATTEMPTS = 3
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024
export const MIN_AUDIO_BYTES = 1000

export class MediaHttpError extends Error {
  status: number
  constructor(status: number, message?: string) {
    super(message || `HTTP ${status}`)
    this.name = 'MediaHttpError'
    this.status = status
  }
}

export function isTransientMediaError(error: unknown): boolean {
  const err = error as { status?: number; name?: string } | null
  if (error instanceof MediaHttpError || Number.isInteger(err?.status)) {
    const s = err!.status!
    return [408, 425, 429].includes(s) || s >= 500
  }
  return error instanceof TypeError || err?.name === 'TimeoutError'
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function retryMediaOperation<T>(
  operation: (attempt: number) => Promise<T>,
  {
    attempts = MEDIA_ATTEMPTS,
    sleep = defaultSleep,
    onAttempt = () => {},
  }: {
    attempts?: number
    sleep?: (ms: number) => Promise<void>
    onAttempt?: (attempt: number, error: unknown, willRetry: boolean) => void | Promise<void>
  } = {},
): Promise<T> {
  let lastError: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await operation(attempt)
    } catch (error) {
      lastError = error
      const willRetry = attempt < attempts && isTransientMediaError(error)
      await onAttempt(attempt, error, willRetry)
      if (!willRetry) throw error
      await sleep(350 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 150))
    }
  }
  throw lastError
}

export function runMediaOperationOnce<T>(inFlight: Map<string, Promise<T>>, id: string, operation: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(id)
  if (existing) return existing
  const pending = Promise.resolve().then(operation).finally(() => {
    if (inFlight.get(id) === pending) inFlight.delete(id)
  })
  inFlight.set(id, pending)
  return pending
}

export function isRetryableVoiceMemo(memo: { status?: string; transcript?: string; blob?: { size?: number } } | null | undefined): boolean {
  const size = Number(memo?.blob?.size || 0)
  return memo?.status === 'failed' && (
    (typeof memo.transcript === 'string' && memo.transcript.trim().length > 0) ||
    (size >= MIN_AUDIO_BYTES && size <= MAX_AUDIO_BYTES)
  )
}
