import { linkTarget } from '../lib/linkTarget.ts'
import { fileUrl, fileKind, appBasePath, pageUrl } from '../lib/path.ts'

export type Resource = {
  kind: 'file' | 'web' | 'chat'
  target: string
  title: string
  line?: number
  fragment?: string
}
export type Child = Resource & {
  id: string
  parent?: string
  position?: number
}
export type Group = {
  id: string
  last: number
  tabs: Child[]
}
export type Workspace = { groups: Group[]; recent: string[]; seen: Record<string, number> }

export const blankWorkspace = (): Workspace => ({ groups: [], recent: [], seen: {} })
export const isId = (id: string) => typeof id === 'string' && /^[a-z\d][\w-]{7,100}$/i.test(id)
export function persistable(r: Resource) {
  if (r.kind !== 'web') return true
  try {
    const url = new URL(r.target)
    return !url.username && !url.password && !/(?:token|signature|secret|login|auth|passwd|password|session|code|credential|api[-_]?key|x-amz-|access_key|(?:^|[?&#])(?:key|sig)=)/i.test(url.search + url.hash)
  } catch { return false }
}

export function compactWorkspace(ws: Workspace): Workspace {
  return {
    ...ws,
    groups: ws.groups.map(g => {
      const tabs = g.tabs.filter(persistable)
      const valid = new Set(tabs.map(t => t.id))
      return { ...g, tabs: tabs.map(t => t.parent && !valid.has(t.parent) ? { ...t, parent: undefined } : t) }
    }),
  }
}
function validChild(c: Child) {
  return c && isId(c.id) && typeof c.title === 'string' && typeof c.target === 'string' &&
    ((c.kind === 'file' && /^(?:~?\/)/.test(c.target) && !c.target.startsWith('//')) ||
     (c.kind === 'chat' && isId(c.target)) ||
     (c.kind === 'web' && /^https?:\/\//i.test(c.target) && persistable(c)))
}
export function parseWorkspace(text: string | null): Workspace {
  if (!text) return blankWorkspace()
  const data = JSON.parse(text)
  if (!Array.isArray(data?.groups)) return blankWorkspace()
  const out = blankWorkspace()
  for (const g of data.groups) {
    if (!g || !isId(g.id) || !Array.isArray(g.tabs)) continue
    out.groups.push({ id: g.id, last: Number(g.last) || 0, tabs: g.tabs.filter(validChild) })
  }
  if (Array.isArray(data.recent)) out.recent = data.recent.filter(isId).slice(0, 40)
  for (const [id, at] of Object.entries(data.seen || {})) {
    if (isId(id) && typeof at === 'number') out.seen[id] = at
  }
  return out
}

export function visit(ws: Workspace, id: string, now: number): Workspace {
  const prior = ws.groups.find(g => g.id === id)
  const group = { id, last: now, tabs: prior?.tabs || [] }
  // Bound empty groups without dropping a single open file.
  let empty = 0
  const groups = [group, ...ws.groups.filter(g => g.id !== id)].filter(g => g.tabs.length || ++empty <= 12)
  return { ...ws, groups, recent: [id, ...ws.recent.filter(i => i !== id)].slice(0, 40) }
}

export const resourceKey = (r: Resource) => r.kind + '|' + r.target
// The array also records recency for the compact menu. Parent IDs preserve the full tree.
export const latestChild = (group: Group, tab: Child) =>
  ({ ...group, tabs: [...group.tabs.filter(t => t.id !== tab.id), tab] })

export function openChild(group: Group, resource: Resource, newId: string, parent?: string) {
  const key = resourceKey(resource)
  const existing = group.tabs.find(t => resourceKey(t) === key)
  if (existing) {
    const next = resource.fragment || resource.line
      ? { ...existing, fragment: resource.fragment, line: resource.line, position: 0 }
      : existing
    return { group: latestChild(group, next), tab: next }
  }
  const tab = { ...resource, id: newId, parent: group.tabs.some(t => t.id === parent) ? parent : undefined }
  return { group: { ...group, tabs: [...group.tabs, tab] }, tab }
}

export function closeChild(group: Group, id: string): Group {
  const parent = group.tabs.find(t => t.id === id)?.parent
  return { ...group, tabs: group.tabs.filter(t => t.id !== id).map(t => t.parent === id ? { ...t, parent } : t) }
}

export function tabTree(tabs: Child[]) {
  const rows: { tab: Child; level: number }[] = []
  const seen = new Set<string>()
  const kids = new Map<string, Child[]>()
  for (const t of tabs) {
    const id = t.parent || ''
    if (!kids.has(id)) kids.set(id, [])
    kids.get(id)!.push(t)
  }
  const add = (tab: Child, level = 0) => {
    if (seen.has(tab.id)) return
    seen.add(tab.id)
    rows.push({ tab, level })
    for (const child of kids.get(tab.id) || []) add(child, level + 1)
  }
  for (const tab of kids.get('') || []) add(tab)
  // Corrupt parent references must not strand a saved tab.
  for (const tab of tabs) if (!seen.has(tab.id)) add(tab)
  return rows
}

export const fileName = (path: string) => path.split('/').filter(Boolean).at(-1) || 'File'
export function fileResource(path: string, title?: string, line?: number, fragment?: string): Resource {
  return { kind: 'file', title: title?.trim().slice(0, 160) || fileName(path), target: path, line, fragment }
}

function labelFor(title?: string) {
  const text = title?.trim()
  return text && !/^(?:https?:|\/|~\/)/i.test(text) ? text.slice(0, 160) : ''
}

export function destination(raw: string, label: string, cwd: string, origin: string, mount = ''): Resource | null {
  const title = labelFor(label)
  const input = raw.trim()
  if (!input || /[\u0000-\u001f\u007f]/.test(input) || input.startsWith('#')) return null
  const mounts = [...new Set([mount, '', '/v3'])]
  const isHttp = /^(?:https?:)?\/\//i.test(input)
  if (isHttp || mounts.some(prefix => input.startsWith(prefix + '/api/') || input.startsWith(prefix + '/#'))) {
    let url: URL
    try { url = new URL(input, origin) } catch { return null }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null
    if (url.origin === origin) {
      if (/^\/(?:home|Users|mnt|tmp|workspace)\//.test(url.pathname)) {
        const path = linkTarget(url.pathname + url.hash)
        if (path.kind === 'file') return fileResource(path.path, title, path.line, path.fragment)
      }
      for (const prefix of mounts) {
        const path = url.pathname
        const frag = url.hash.slice(1)
        if ((path === prefix + '/' || path === prefix) && /^[a-f\d-]{36}$/i.test(frag)) {
          return { kind: 'chat', target: frag, title: title || 'Linked chat' }
        }
        let file = ''
        if (['/api/file','/api/files/raw','/api/files/html','/api/files/media'].some(route => path === prefix + route)) file = url.searchParams.get('path') || ''
        if (path.startsWith(prefix + '/api/page/')) {
          try { file = decodeURIComponent(path.slice((prefix + '/api/page').length)) } catch { return null }
        }
        if (file && /^~?\/(?!\/)/.test(file) && !/[\u0000-\u001f\u007f]/.test(file)) {
          return fileResource(file, title, undefined, frag)
        }
      }
      if (/^\/(?:v3\/)?api\/(?:file|files|page)(?:\/|$)/.test(url.pathname)) return null
    }
    return { kind: 'web', target: url.href, title: title || url.hostname.replace(/^www\./, '') }
  }
  const result = linkTarget(input, cwd, mount || '/')
  if (result.kind === 'file' && !result.relative) return fileResource(result.path, title, result.line, result.fragment)
  if (result.kind === 'web' && /^https?:\/\//i.test(result.href)) return destination(result.href, label, cwd, origin, mount)
  return null
}

export function resourceFor(target: string, title = '', cwd = '') {
  return destination(target, title, cwd, location.origin, appBasePath())
}
export function shareUrl(r: Resource) {
  if (r.kind === 'web') return r.target
  if (r.kind === 'chat') return location.origin + appBasePath() + '/#' + r.target
  const base = fileKind(r.target) === 'html' ? pageUrl(r.target) : fileUrl(r.target)
  return location.origin + base + (r.fragment ? '#' + r.fragment : '')
}
