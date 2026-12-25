import { decodedFileTarget } from '../lib/linkTarget.ts'
import { fileKind } from '../lib/path.ts'

export const effects = ['move-history', 'pulse-history', 'pulse-attach'] as const
export type Effect = typeof effects[number]
export type Rules = { on: Map<string, Effect>; increases: Map<string, Effect>; data?: unknown }

export function liveLink(raw: string, cwd?: string) {
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return
  const link = decodedFileTarget(raw, cwd)
  if (link.kind !== 'file' || link.relative || !link.path.startsWith('/')) return
  const {path} = link
  const kind = fileKind(path.replace(/[?#]/g, '_'))
  if (kind !== 'video' && kind !== 'html') return
  const root = cwd?.replace(/\/+$/, '')
  const inProject = !!root && root.startsWith('/') && path.startsWith(root + '/')
  return {path, kind, inProject} as const
}

export function companion(path: string) {
  return path.replace(/\.html?$/i, '.live.json')
}

export function parseRules(text: string): Rules {
  const value = JSON.parse(text)
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Expected live settings')
  function bindings(input: unknown) {
    const map = new Map<string, Effect>()
    if (input === undefined) return map
    if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('Expected bindings')
    for (const [name, action] of Object.entries(input)) {
      if (map.size >= 32 || !/^[\w.-]{1,64}$/.test(name) || !effects.includes(action)) throw new Error('Unknown live binding')
      map.set(name, action)
    }
    return map
  }
  return {on:bindings(value.on), increases:bindings(value.increases), data:value.data}
}

export const fileLimit = 8 * 1024 * 1024
export function shareable(file: Pick<File, 'type' | 'name' | 'size'>) {
  return file.size <= fileLimit && (/^(?:image\/(?:png|jpeg|gif|webp|avif)|text\/(?:plain|csv|markdown)|application\/json)$/i.test(file.type)
    || (!file.type && /\.(?:txt|csv|md|json|png|jpe?g|gif|webp|avif)$/i.test(file.name)))
}

// Check the stream too. A missing or compressed Content-Length cannot bypass
// the limits, even if an agent accidentally linked a very large local file.
export async function boundedText(response: Response, maxBytes: number) {
  if (!response.ok || !response.body) throw new Error('File unavailable (' + response.status + ')')
  const reader = response.body.getReader(), decoder = new TextDecoder()
  let text = '', size = 0
  if (Number(response.headers.get('Content-Length')) > maxBytes) {
    await reader.cancel()
    throw new Error('File too large')
  }
  while (true) {
    const {value, done} = await reader.read()
    if (done) return text + decoder.decode()
    if ((size += value.byteLength) > maxBytes) {
      await reader.cancel()
      throw new Error('File too large')
    }
    text += decoder.decode(value, {stream:true})
  }
}
