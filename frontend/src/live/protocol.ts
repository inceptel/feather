import { decodedFileTarget } from '../lib/linkTarget.ts'
import { fileKind } from '../lib/path.ts'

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
