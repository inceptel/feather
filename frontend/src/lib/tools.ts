import { createTwoFilesPatch } from 'diff'

// Unified tool normalization across Claude, Codex, OMP, and Antigravity (agy).
const ALIASES: Record<string, string> = {
  // Claude / OMP
  read: 'Read', write: 'Write', edit: 'Edit', bash: 'Bash', grep: 'Grep', glob: 'Glob', find: 'Glob',
  task: 'Agent', agent: 'Agent', webfetch: 'WebFetch', fetch: 'WebFetch', websearch: 'WebSearch',
  // Codex
  exec_command: 'Bash', exec: 'Bash', apply_patch: 'Patch', write_stdin: 'Input', web_search: 'WebSearch',
  // Antigravity (agy)
  read_file: 'Read', write_file: 'Write', edit_file: 'Edit', run_command: 'Bash',
  search_web: 'WebSearch', invoke_subagent: 'Agent', update_steps: 'Steps',
  ask_question: 'Ask', manage_task: 'Task', schedule: 'Schedule',
}

export const TOOL_ICONS: Record<string, string> = {
  Read: '📄', Write: '✏️', Edit: '✂️', Patch: '✂️', Bash: '⚡', Grep: '🔍',
  Glob: '🗂️', WebFetch: '🌐', WebSearch: '🔎', Agent: '🤖', Steps: '☑', Input: '↵',
}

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

export function toolSummary(rawName: string, inp: Record<string, any> = {}, intent = ''): { name: string; summary: string } {
  const name = canonicalToolName(rawName)
  if (intent.trim()) return { name, summary: intent.trim() }
  if (str(inp?.toolSummary)) return { name, summary: str(inp.toolSummary) }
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
    case 'Bash': {
      const cmd = extractCommand(inp).split('\n')[0]
      return { name, summary: cmd.length > 72 ? `${cmd.slice(0, 72)}…` : cmd || 'Running command' }
    }
    case 'Patch': {
      const raw = str(inp?.raw) || str(inp?.input) || str(inp?.patch)
      const file = raw.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/m)?.[1]
      return { name, summary: file ? file.split('/').slice(-2).join('/') : 'Applying patch' }
    }
    case 'Grep':
    case 'Glob':
      return { name, summary: str(inp?.pattern) || short || 'Searching' }
    case 'WebSearch':
      return { name, summary: str(inp?.query) || 'Web search' }
    case 'WebFetch':
      return { name, summary: str(inp?.url) || 'Fetching URL' }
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
      return { name, summary: first ? first.slice(0, 72) : '' }
    }
  }
}

export type DiffLine = { line: string; kind: 'hunk' | 'add' | 'del' | 'ctx' }

export function extractUnifiedDiff(rawName: string, inp: Record<string, any> = {}): DiffLine[] | null {
  const name = canonicalToolName(rawName)
  // Claude Edit (old_string / new_string) OR agy edit_file (Target / Replacement)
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
  // Codex apply_patch raw unified-like patch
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
