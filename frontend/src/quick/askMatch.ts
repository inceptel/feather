import type { SessionItem } from '../api'
import { prose } from '../lib/prose.ts'
import { prepareDirectory, near } from './match.ts'
import { messageFor, readPhrase, wordsOf } from './phrase.ts'

// A question can name its subject anywhere. Keep what the person actually
// wrote separate from the words used to find it.
const skip = new Set(('a an the this these those my our your i me mine we you it they them he she us his her its their ' +
  'please thanks thank hi hey okay ok so and or to from for of by if in on at as with about back into up out ' +
  'how why what which who where when can will could should would want need like get got be been being have having ' +
  'has had are were is was am s t m d re ll ve do does did don just really also there that then yet still already ' +
  'now right say ask tell send show find look give take help go jump switch open bring check chat project called ' +
  'remember discuss discussed think going let make see working work').split(' '))
const general = new Set(('ai app bug bot build change class claude code codex continue copy course data day document ' +
  'download draft email example file film fix folder going grade help image idea last latest link live make message ' +
  'month more new next number old one other page paper photo picture post problem question read recent reply report ' +
  'review run search series share social start status short story student task test thing time today tomorrow update ' +
  'version video website week yesterday monday tuesday wednesday thursday friday saturday sunday').split(' '))
const clean = (key:string) => key.replace(/([^aeiou])ie$/, '$1y')
const keys = (value:string) => wordsOf(value).map(w=>clean(w.key)).filter(k=>!skip.has(k))
const isSpecific = (k:string) => /^\d+$/.test(k)
  ? /^\d{3,6}$/.test(k) && !/^(?:19|20)\d\d$/.test(k)
  : k.length >= 4 && !general.has(k)
const folder = (s:SessionItem) => {
  const dir=s.cwd?.split('/').filter(Boolean).at(-1) || ''
  return /^(new-chat-?\d*|projects?|home|user|tmp)$/i.test(dir) ? [] : keys(dir)
}

export function askIndex(rows:SessionItem[]) {
  const frequency = new Map<string,number>()
  const chats=prepareDirectory(rows).map(to=>{
    const words=to.title.map(clean).filter(k=>!skip.has(k))
    const names=new Set(words)
    for (const k of names) frequency.set(k,(frequency.get(k)||0)+1)
    return { ...to,words,names,folder:folder(to.s),full:to.s.title.trim().toLowerCase() }
  })
  return { chats, frequency }
}
type Index = ReturnType<typeof askIndex>
export type Choice = { session:SessionItem; message:string; evidence?:number }
export type AskResult = { best?: Choice; choices:Choice[]; terms:string[]; original:string; navigate:boolean }

const goTo = /^(?:(?:hey|ok|okay)\s+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:(?:go|take me|bring me|jump|switch|return) (?:back )?(?:to|into)|open|show me (?:the |my )?chat|find (?:the |my )?chat)\s+/i
function intent(raw:string) {
  const original=raw.trim()
  const nav=goTo.test(original) || /^(?:please )?(?:show me|find)\b.*\bchat[?.!]*$/i.test(original)
  const p=readPhrase(original.replace(goTo,''))
  const course=/^(?:data\s*)?\d{3,6}\b/i.test(p.address)
  const explicit=p.literal && !/\b(?:https?|ftp|mailto)$/i.test(p.address)
  const address=explicit || course ? p.address : original.replace(goTo,'')
  const literal=address.trim().toLowerCase().replace(/[.?!]+$/,'')
  const words=keys(address).slice(0,100)
  if (course && p.body && !explicit) words.push(...keys(p.body))
  const message=(chat:Index['chats'][number],bare:boolean) => {
    if (nav) return ''
    if (explicit) return p.body || ''
    if (course && (p.body || /^(?:data\s*)?\d{3,6}[ .,]*(?:(?:more|new|check|student|my|some)\s+)*(?:e-?mails?|messages?)\b/i.test(p.address)))
      return messageFor(p,chat.keys)
    return bare ? '' : original
  }
  return {original,nav,literal,words,message,explicit,course,body:p.body}
}

// Use at most a few topic words for a debounced lookup in Feather's own
// index. No search for incomplete addresses, paths, URLs or pasted secrets.
function topics(raw:string, words:string[]) {
  if (!prose(raw,1200) || /:|\bkey\b/iu.test(raw)) return []
  // Hyphens keep a short quoted name together in the server's full-text
  // search. “The Gallery” is more specific than the word “gallery”.
  const phrase=raw.match(/["“]([\p{L}]{1,24}(?: [\p{L}]{1,24}){1,2})["”]/u)?.[1] ||
    raw.match(/\b[Tt]he \p{Lu}[\p{L}]{3,23}\b/u)?.[0]
  if (phrase && keys(phrase).some(isSpecific)) return [phrase.toLowerCase().replaceAll(' ','-')]
  return [...new Set(words.filter(k=>isSpecific(k) && /^[\p{L}]{4,24}$/u.test(k)))].slice(0,3)
}

export function askMatches(raw:string,index:Index):AskResult {
  const req=intent(raw)
  const {words,literal}=req
  const tokens=new Set(words)
  // Phone dictation sometimes separates a compound name or joins two words.
  const joined = new Set(words.slice(1).map((w,i)=>words[i]+w))
  const ranked=[]
  const number=req.course && words.find(k=>/^\d{3,6}$/.test(k) && isSpecific(k))
  for (const chat of index.chats) {
    const whole=!!literal && literal===chat.full
    if (number && !whole && !chat.names.has(number)) continue
    const hits=[...chat.names].filter(k=>tokens.has(k) || (k.length>=6 && joined.has(k)))
    let adjacent=false
    for (let i=1;i<chat.words.length;i++) {
      const pair=chat.words[i-1]+chat.words[i]
      if (pair.length>=6 && (tokens.has(pair) || joined.has(pair))) { adjacent=true; break }
    }
    const specificity = hits.filter(isSpecific)
    const folderMatch=chat.folder.some(k=>isSpecific(k) && tokens.has(k))
    const last=words.at(-1) || ''
    const similar=!whole && !hits.length && !adjacent && chat.words.some(k=>
      (last.length>=3 && !/\d/.test(last) && k.startsWith(last)) ||
      words.some(w=>isSpecific(w) && near(w,k)))
    if (!whole && !adjacent && !hits.length && !folderMatch && !similar) continue
    const unique=specificity.some(k=>index.frequency.get(k)===1)
    const named=adjacent && (specificity.length>0 || words.some(k=>k.length>=6 && chat.words.join('').includes(k)))
    const oneName=unique && words.every(k=>!isSpecific(k) || chat.names.has(k))
    const strong=whole || named || (hits.length>=2 && specificity.length>0) || oneName
    const compound=hits.some(k=>k.length>=6 && joined.has(k))
    const score=(whole?100:0) + (adjacent?12:0) + (compound?7:0) + hits.length*2 + specificity.length*4 +
      (unique?2:0) + (number && hits.some(k=>k==='message' || k==='grade')?4:0) + (folderMatch?1:0) + (similar?1:0)
    const bare=whole || (words.length>0 && (words.every(k=>chat.names.has(k)) ||
      chat.words.join('').includes(words.join(''))) &&
      !/[?]|\b(?:can|could|please|send|where|when|who|why|how|what|do|check|show|tell|find|make|fix|help|ask|give|get)\b/i.test(req.original))
    ranked.push({chat, score, strong, whole, named, choice:{session:chat.s,message:req.message(chat,bare)}})
  }
  // Activity orders equally good suggestions, never resolves a tie for delivery.
  ranked.sort((a,b)=>b.score-a.score || a.chat.rank-b.chat.rank)
  const [first,second]=ranked
  const decisive=first?.strong && (!second || (first.whole && !second.whole) ||
    (first.score-second.score>=4 && !(first.named && second.named)))
  const best=decisive && !raw.includes('\n') && !/\b(?:instead of|except|not (?:the |my )?chat)\b/i.test(raw) ? first.choice : undefined
  return { best, choices:ranked.slice(0,6).map(r=>r.choice), terms:best ? [] : topics(raw,words),
    original:req.explicit ? req.body || '' : req.original, navigate:req.nav }
}

// A passing mention (even a very recent one) cannot authorize a send.
// The user can explicitly choose a message result or open it without sending.
export function withEvidence(result:AskResult,index:Index,hits:SessionItem[]):Choice[] {
  const counts=new Map(hits.map(s=>[s.id,s.match?.count || 0]))
  const found=new Map(result.choices.map(c=>[c.session.id,c]))
  for (const {s} of index.chats) {
    if (counts.get(s.id) && !found.has(s.id))
      found.set(s.id,{session:s,message:result.navigate ? '' : result.original})
  }
  return [...found.values()].map(c=>({...c,evidence:counts.get(c.session.id)||0}))
    .sort((a,b)=>b.evidence-a.evidence)
}
