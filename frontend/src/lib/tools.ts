import type { IconName } from '../components/Icon'
import { createTwoFilesPatch } from 'diff'

// Unified tool normalization across Claude, Codex, OMP, and Antigravity (agy).
// Null-prototype maps prevent prototype lookup bugs for names like "__proto__" or "toString".
const ALIASES: Record<string, string> = Object.assign(Object.create(null), {
  read: 'Read', write: 'Write', edit: 'Edit', bash: 'Bash', grep: 'Grep', glob: 'Glob', find: 'Glob',
  task: 'Agent', agent: 'Agent', webfetch: 'WebFetch', fetch: 'WebFetch', websearch: 'WebSearch',
  exec_command: 'Bash', exec: 'Bash', apply_patch: 'Patch', write_stdin: 'Input', web_search: 'WebSearch',
  view_image: 'Image', ipython: 'IPython', rlm: 'Eval', run: 'Web',
  read_file: 'Read', write_file: 'Write', edit_file: 'Edit', run_command: 'Bash',
  search_web: 'WebSearch', invoke_subagent: 'Agent', update_steps: 'Steps',
  ask_question: 'Ask', manage_task: 'Task', schedule: 'Schedule',
})

export const TOOL_ICONS: Record<string, IconName> = Object.assign(Object.create(null), {
  Read: 'file', Write: 'pencil', Edit: 'diff', Patch: 'diff', Bash: 'terminal', Grep: 'grep',
  Glob: 'files', WebFetch: 'web', WebSearch: 'search', Web: 'web', Agent: 'agent', Steps: 'steps', Input: 'enter', Image: 'image', IPython: 'code', Eval: 'code',
} satisfies Record<string, IconName>)

function str(v: unknown): string { return typeof v === 'string' ? v : '' }

export function canonicalToolName(raw: string): string {
  const cleaned = String(raw || '').replace(/^default_api:/, '').replace(/^mcp__.+?__/, '')
  const leaf = cleaned.split('.').pop() || cleaned
  return ALIASES[cleaned.toLowerCase()] || ALIASES[leaf.toLowerCase()] || leaf || 'Tool'
}

export function extractFilePath(inp: Record<string, any>): string {
  return str(inp?.file_path) || str(inp?.path) || str(inp?.Path) || ''
}

export function extractCommand(inp: Record<string, any>): string {
  return str(inp?.command) || str(inp?.cmd) || str(inp?.CommandLine) || str(inp?.raw) || ''
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|ico|heic|heif)$/i

export function isImageFilePath(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const clean = raw.trim().split('?')[0].split('#')[0].replace(/:\d+(?::\d+)?$/, '')
  return IMAGE_FILE_EXT_RE.test(clean)
}

export function toolImagePath(rawName: string, inp: Record<string, any> = {}, cwd?: string): string | null {
  const canonical = canonicalToolName(rawName)
  if (canonical !== 'Image' && canonical !== 'Read') return null
  const raw = extractFilePath(inp) || (canonical === 'Image' ? (str(inp?.image_path) || str(inp?.file)) : '')
  if (!raw) return null
  if (canonical === 'Read' && !isImageFilePath(raw)) return null
  if (raw.startsWith('/') || raw.startsWith('~/')) return raw
  if (cwd && !/^[a-z][a-z\d+.-]*:/i.test(raw)) {
    return `${cwd.replace(/\/$/, '')}/${raw.replace(/^\.\//, '')}`
  }
  return null
}

function escapeControl(s: string): string {
  return s.replace(/\x03/g, '^C').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
}

function summarizeWebRun(inp: Record<string, any>): string {
  if (Array.isArray(inp?.search_query) && inp.search_query.length) {
    return `Search · ${inp.search_query.map((q: any) => q?.q || q).filter(Boolean).join(', ')}`
  }
  if (Array.isArray(inp?.image_query) && inp.image_query.length) {
    return `Images · ${inp.image_query.map((q: any) => q?.q || q).filter(Boolean).join(', ')}`
  }
  if (Array.isArray(inp?.weather) && inp.weather.length) {
    return `Weather · ${inp.weather.map((w: any) => w?.location || w).filter(Boolean).join(', ')}`
  }
  if (Array.isArray(inp?.finance) && inp.finance.length) {
    return `Finance · ${inp.finance.map((f: any) => f?.ticker || f).filter(Boolean).join(', ')}`
  }
  if (Array.isArray(inp?.open) && inp.open.length) {
    return `Open · ${inp.open.map((o: any) => o?.ref_id || o?.url || o).filter(Boolean).join(', ')}`
  }
  return str(inp?.q) || str(inp?.query) || str(inp?.url) || 'Web'
}

export function toolSummary(rawName: string, inp: Record<string, any> = {}, intent = ''): { name: string; summary: string } {
  // Unwrap Codex nested codemode exec(`tools.exec_command({...})`)
  if (String(rawName).toLowerCase() === 'exec' && typeof inp?.code === 'string') {
    const m = inp.code.match(/tools\.([a-zA-Z0-9_]+)\s*\(\s*(\{[\s\S]*\})\s*\)/)
    if (m) {
      try { return toolSummary(m[1], JSON.parse(m[2]), intent) } catch {}
    }
  }
  const name = canonicalToolName(rawName)
  const explicitIntent = intent.trim() || str(inp?.i).trim() || str(inp?.toolSummary).trim()
  if (explicitIntent) return { name, summary: explicitIntent }
  const fp = extractFilePath(inp)
  const short = fp ? fp.split('/').slice(-2).join('/') : ''

  switch (name) {
    case 'Read': {
      const start = inp?.StartLine ?? inp?.offset
      return { name, summary: short ? `${short}${start ? ` L${start}` : ''}` : 'Reading file' }
    }
    case 'Write':
    case 'Edit':
      return { name, summary: short || `${name} file` }
    case 'Image':
      return { name, summary: short || 'Viewing image' }
    case 'Bash': {
      const cmd = extractCommand(inp).split('\n')[0]
      return { name, summary: cmd.length > 72 ? `${cmd.slice(0, 72)}…` : cmd || 'Running command' }
    }
    case 'Input': {
      const chars = escapeControl(str(inp?.chars) || str(inp?.input))
      const sid = inp?.session_id != null ? `#${inp.session_id} ` : ''
      return { name, summary: `${sid}${chars.slice(0, 60)}` || 'Sending input' }
    }
    case 'Patch': {
      const raw = str(inp?.raw) || str(inp?.input) || str(inp?.patch)
      const files = [...raw.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(m => m[1])
      if (files.length === 1) return { name, summary: files[0].split('/').slice(-2).join('/') }
      if (files.length > 1) return { name, summary: `${files[0].split('/').slice(-2).join('/')} +${files.length - 1}` }
      return { name, summary: 'Applying patch' }
    }
    case 'Grep':
    case 'Glob':
      return { name, summary: str(inp?.pattern) || short || 'Searching' }
    case 'WebSearch':
      return { name, summary: str(inp?.query) || 'Web search' }
    case 'WebFetch':
      return { name, summary: str(inp?.url) || 'Fetching URL' }
    case 'Web':
      return { name, summary: summarizeWebRun(inp).slice(0, 80) }
    case 'Agent':
      return { name, summary: str(inp?.Role) || str(inp?.description) || str(inp?.subagent_type) || 'Subagent' }
    case 'Steps': {
      const steps = Array.isArray(inp?.steps) ? inp.steps : []
      const done = steps.filter((s: any) => s.status === 'done').length
      const cur = steps.find((s: any) => s.status === 'in_progress')?.title
      return { name, summary: cur ? `${done}/${steps.length} · ${cur}` : `${done}/${steps.length} steps` }
    }
    default: {
      const first = ['description', 'title', 'query', 'url', 'path', 'Path', 'Prompt'].map(k => str(inp?.[k])).find(Boolean)
      if (first) return { name, summary: first.slice(0, 72) }
      const kv = Object.entries(inp || {})
        .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
        .slice(0, 2)
        .map(([k, v]) => `${k}=${String(v).slice(0, 30)}`)
        .join(', ')
      return { name, summary: kv }
    }
  }
}

export function activityDescription(rawName: string, inp: Record<string, any> = {}, intent = ''): string {
  const { name, summary } = toolSummary(rawName, inp, intent)
  if (intent.trim() || str(inp?.i).trim()) return summary
  switch (name) {
    case 'Read': return summary ? `Reading ${summary}` : 'Reading file'
    case 'Edit': case 'Patch': return summary ? `Editing ${summary}` : 'Editing file'
    case 'Write': return summary ? `Writing ${summary}` : 'Writing file'
    case 'Bash': return summary ? `Running ${summary}` : 'Running command'
    case 'Grep': case 'Glob': return summary ? `Searching ${summary}` : 'Searching'
    case 'WebSearch': return summary ? `Searching ${summary}` : 'Searching web'
    case 'WebFetch': return summary ? `Fetching ${summary}` : 'Fetching page'
    default: return summary ? `${name}: ${summary}` : name
  }
}

export interface ToolOutputImage {
  mediaType: string
  data?: string
  path?: string
}

export function toolOutputDisplay(result: any): { text: string; exitCode?: number; truncatedFile?: string; images: ToolOutputImage[] } {
  const images: ToolOutputImage[] = []
  let text = ''
  const hasDisplayText = typeof result?.details?.displayContent?.text === 'string'
  if (hasDisplayText) text = result.details.displayContent.text
  const c = result?.content
  if (typeof c === 'string') {
    if (!hasDisplayText) text = c
  } else if (Array.isArray(c)) {
    const texts: string[] = []
    for (const part of c) {
      if (part?.type === 'image' && part?.source?.type === 'base64' && part.source.data) {
        images.push({ mediaType: part.source.media_type || 'image/png', data: part.source.data })
      } else if (part?.type === 'image' && typeof part?.data === 'string' && part.data) {
        images.push({ mediaType: part.mimeType || part.media_type || 'image/png', data: part.data })
      } else if (part?.type === 'image_file' && typeof part?.path === 'string' && part.path) {
        images.push({ mediaType: part.mimeType || part.media_type || 'image/png', path: part.path })
      } else if (part?.type === 'input_image' && typeof part?.image_url === 'string') {
        const m = part.image_url.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i)
        if (m) images.push({ mediaType: m[1], data: m[2] })
      } else if (!hasDisplayText && typeof part?.text === 'string') {
        texts.push(part.text)
      }
    }
    if (!hasDisplayText) text = texts.join('\n')
  }
  // Clean up Antigravity run_command boilerplate into structured metadata + clean output
  let exitCode: number | undefined
  let truncatedFile: string | undefined
  const truncMatch = text.match(/^The tool's output was truncated due to being too long\. You can find the full output in a file at (file:\/\/\S+)\.\s*\n+(?:Here is a preview[^\n]*:\n+)?/i)
  if (truncMatch) {
    truncatedFile = truncMatch[1].replace(/^file:\/\//, '')
    text = text.slice(truncMatch[0].length)
  }
  text = text.replace(/^(?:Created At|Completed At): [^\n]*\n/gm, '')
  const exitMatch = text.match(/^Command exited with code (\d+)\.\s*\n+(?:Command output:\s*\n)?/)
  if (exitMatch) {
    exitCode = Number(exitMatch[1])
    text = text.slice(exitMatch[0].length)
  }
  return { text: text.trimEnd(), exitCode, truncatedFile, images }
}

export function extractSteps(inp: Record<string, any> = {}): Array<{ title: string; status: string }> | null {
  if (!Array.isArray(inp?.steps) || !inp.steps.length) return null
  return inp.steps.map((s: any) => ({ title: String(s?.title || ''), status: String(s?.status || 'pending') }))
}

export function formatReadableKv(inp: Record<string, any> = {}): Array<{ key: string; value: string }> {
  const skip = new Set(['WaitMsBeforeAsync', 'toolSummary', 'Overwrite', 'Append'])
  const out: Array<{ key: string; value: string }> = []
  for (const [k, v] of Object.entries(inp || {})) {
    if (skip.has(k) || v == null || v === '') continue
    const val = typeof v === 'string' ? v : JSON.stringify(v)
    out.push({ key: k, value: val.length > 600 ? `${val.slice(0, 600)}…` : val })
  }
  return out
}

export type DiffLine = { line: string; kind: 'hunk' | 'add' | 'del' | 'ctx' }

export function extractUnifiedDiff(rawName: string, inp: Record<string, any> = {}): DiffLine[] | null {
  const name = canonicalToolName(rawName)
  const oldStr = inp?.old_string ?? inp?.Target
  const newStr = inp?.new_string ?? inp?.Replacement
  if (name === 'Edit' && typeof oldStr === 'string' && typeof newStr === 'string') {
    const fp = extractFilePath(inp) || 'file'
    const patch = createTwoFilesPatch(fp, fp, oldStr, newStr, 'before', 'after', { context: 3 })
    return patch.split('\n').slice(4).map(line => {
      if (line.startsWith('@@')) return { line, kind: 'hunk' as const }
      if (line.startsWith('+')) return { line, kind: 'add' as const }
      if (line.startsWith('-')) return { line, kind: 'del' as const }
      return { line, kind: 'ctx' as const }
    })
  }
  if (name === 'Patch') {
    const raw = str(inp?.raw) || str(inp?.input) || str(inp?.patch)
    if (!raw) return null
    return raw.split('\n').slice(0, 200).map(line => {
      if (line.startsWith('@@') || line.startsWith('***')) return { line, kind: 'hunk' as const }
      if (line.startsWith('+')) return { line, kind: 'add' as const }
      if (line.startsWith('-')) return { line, kind: 'del' as const }
      return { line, kind: 'ctx' as const }
    })
  }
  return null
}

export function extractWriteContent(inp: Record<string, any> = {}): string {
  return str(inp?.content) || str(inp?.Content) || ''
}
