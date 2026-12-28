import type { SessionItem } from '../api'
import { directChat } from '../replies/format.ts'
import { sessionPattern } from '../lib/navigation.ts'
import { genericTitle } from '../mobile/library.ts'
import { messageFor, readPhrase, wordsOf, type Phrase } from './phrase.ts'

const filler = new Set(('the a an about on for in of and at please my to that into chat class course project ' +
  'have had has now just hey hi some new more again check tell ask say look go send do work ' +
  'came got get from it your can you could there message').split(' '))
const weak = new Set(('ai app file student data update task next code bot video report film review paper idea ' +
  'plan article problem folder test help codex claude omp terminal bug issue fix change status ' +
  'continue latest keep finish going give new today yesterday now recent also other show need ' +
  'what why when which who how have find write draft run reply read ready search class lesson').split(' '))

export function canRoute(s: SessionItem) {
  return sessionPattern.test(s.id) && directChat(s) &&
    typeof s.title === 'string' && !genericTitle(s.title.trim()) && !/^new chat$/i.test(s.title.trim())
}

export function prepareDirectory(items: SessionItem[]) {
  // The server already orders by activity. A directory can also contain
  // recently created items from this window, ahead of the next refresh.
  return items.filter(canRoute).map((s,rank) => {
    const title = wordsOf(s.title).map(w => w.key)
    return { s, rank, title, keys:new Set(title) }
  })
}
export type Destination = ReturnType<typeof prepareDirectory>[number]
export type Match = { to:Destination; message:string }

function targetWords(p: Phrase) {
  const keys = p.words.map(w => w.key)
  const first = keys.findIndex(k => !filler.has(k))
  if (first < 0) return { anchor:'', cues:[] }
  const course = keys[first]==='data' && /^\d+$/.test(keys[first+1])
  const index = first + Number(course)
  const anchor = keys[index]
  const cues = [...new Set(keys.slice(index,index+7).filter(k=>!filler.has(k) || k==='message'))]
  return { anchor, cues }
}

// Correct a single slip in a name for suggestions only, never for a send.
export function near(a: string, b: string) {
  if (a.length<4 || Math.abs(a.length-b.length)>1 || /\d/.test(a+b)) return false
  let i=0
  while (i<a.length && a[i]===b[i]) i++
  return a.slice(i+Number(a.length>=b.length))===b.slice(i+Number(b.length>=a.length)) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2))
}

export function matchChats(raw: string, directory: Destination[]) {
  const p = readPhrase(raw)
  const {anchor,cues} = targetWords(p)
  const numeric = /^\d+$/.test(anchor)
  // Only a bare course number can borrow a cue from the message. An
  // explicitly named destination takes priority over anything after ":".
  if (numeric && cues.length===1 && p.body) {
    const topics = wordsOf(p.body).map(w=>w.key).filter(k=>k==='message' || k==='grade')
    cues.push(...new Set(topics))
  }
  const full = p.address.trim().toLowerCase()
  const exact: { to:Destination; score:number; hits:number; whole:boolean }[] = []
  const similar: Destination[] = []
  for (const to of directory) {
    // Synonyms and stemming help retrieval, but "4270 emails" is not
    // an exact title match for "4270 messages".
    const whole = anchor && to.s.title.trim().toLowerCase()===full
    if (whole || (anchor && to.keys.has(anchor))) {
      const hits = cues.reduce((n,k)=>n+Number(to.keys.has(k)),0)
      // A newer row wins the display order, never permission to send if
      // another chat has the same evidence. Older precise matches can win.
      const recent = to.rank < 20 ? 2 : 0
      exact.push({to, hits, whole: !!whole, score: (whole ? 100 : 0) + hits*10 + recent})
    } else if (anchor && !numeric && to.title.some(k=>k.startsWith(anchor) || near(anchor,k))) {
      similar.push(to)
    }
  }
  exact.sort((a,b)=>b.score-a.score || a.to.rank-b.to.rank)
  const first=exact[0], second=exact[1]
  const specific = numeric ? anchor.length>=3 && !/^(?:19|20)\d{2}$/.test(anchor) :
    anchor.length>=3 && !weak.has(anchor)
  const enough = first && (first.whole || specific || first.hits>=2)
  const clear = enough && (!second || (first.whole && !second.whole) || first.hits>second.hits)
  const choice = (to:Destination): Match => ({ to, message:messageFor(p,to.keys) })
  return {
    p, anchor, best: clear ? choice(first.to) : undefined,
    options: [...exact.map(hit=>hit.to), ...similar].map(choice),
  }
}
