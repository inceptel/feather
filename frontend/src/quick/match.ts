import type { SessionItem } from '../api'
import { directChat } from '../replies/format.ts'
import { wordsOf } from './phrase.ts'

const sessionPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
function genericTitle(title: string) {
  return !title || /^(?:# AGENTS\.md|[0-9a-f]{8}$|This Feather chat is set up|Generate a concise title|<environment_context>|<system|<permissions |\[feather-sidecar |You are a Feather |You are an? (?:automated |background )?worker)/i.test(title)
}

export function canRoute(s: SessionItem) {
  return sessionPattern.test(s.id) && directChat(s) &&
    typeof s.title === 'string' && !genericTitle(s.title.trim()) && !/^new chat$/i.test(s.title.trim())
}

export function prepareDirectory(items: SessionItem[]) {
  // The server already orders by activity. A directory can also contain
  // recently created items from this window, ahead of the next refresh.
  return items.filter(canRoute).map((s,rank) => {
    const title = wordsOf(s.title).map(w => w.key)
    return { s, rank, title }
  })
}
// Correct a single slip in a name for suggestions only, never for a send.
export function near(a: string, b: string) {
  if (a.length<4 || Math.abs(a.length-b.length)>1 || /\d/.test(a+b)) return false
  let i=0
  while (i<a.length && a[i]===b[i]) i++
  return a.slice(i+Number(a.length>=b.length))===b.slice(i+Number(b.length>=a.length)) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2))
}
