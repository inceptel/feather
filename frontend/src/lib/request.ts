import { apiUrl } from './path'

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), init)
  if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
    throw new Error('Sign in to Feather again. Your message has not been confirmed.')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  if (data === null && res.status !== 204) throw new Error('Invalid response from Feather')
  return data as T
}

export const post = <T>(path: string, body?: any, headers?: Record<string, string>, signal?: AbortSignal) =>
  req<T>(path, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
    body: body === undefined ? '{}' : JSON.stringify(body),
  })
