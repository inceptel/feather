import type { ChatMessage } from '../api'
import { prose } from '../lib/prose.ts'
import { readNote } from '../replies/format.ts'
import { agentNotice } from '../lib/agentNotice.ts'

export interface Sample {
  draft:string
  topic:string
  recent:string[]
  reply:string
}

export function validSample(value:unknown):value is Sample {
  const x=value as Sample
  return !!x && prose(x.draft,250) && !!x.draft.trim() && prose(x.topic,90) && prose(x.reply,220)
    && Array.isArray(x.recent) && x.recent.length<=3 && x.recent.every(v=>prose(v,130))
    && Object.keys(x).every(k=>['draft','topic','reply','recent'].includes(k))
}

// Input can continue for the whole duration of a request. Capture the prefix
// ending at a word boundary. Never ship the word still under the caret.
export function completed(text:string) {
  if (!text || !prose(text,12_000)) return ''
  const prefix=text.replace(/[^\s,?!;:…]+$/u,'')
  const done=/[.!?…]$/u.test(text) ? text : prefix
  // One word at the start of the next sentence has no local context yet.
  // Check the previous sentence now and include the opener with its next
  // word or final punctuation to avoid locking in a premature guess.
  const end=done.trimEnd().replace(/([.!?…])\s+\p{L}+$/u,'$1')
  const words=end.match(/\p{L}+/gu) || []
  // Joined words often look like only one or two tokens to a word counter.
  const possibleJoin=words.some(w=>w.length>=7 && /[a-z][vbnm][a-z]/i.test(w))
  if(words.length<3 && !(possibleJoin && (words.length>1 || /[.!?…]$/u.test(end)))) return ''
  return end
}

function hint(raw:string,limit:number) {
  // Skip entire private lines. Do not truncate a credential into something
  // that looks like prose, or pass tool results and code fences through.
  if (!raw || raw.includes('\x60') || raw.length>8000) return ''
  const line=raw.split('\n').filter(str=>!!str.trim() && prose(str,2400)).at(-1)
  if (!line) return ''
  const clean=line.replace(/\s+/g,' ').trim()
  return clean.length>limit ? clean.slice(0,limit).replace(/\s+\S*$/,'') : clean
}

export function sample(prefix:string,topic:string,history:ChatMessage[],quote=''):Sample {
  const recent:string[]=[]
  for(let n=history.length-1;n>=0 && n>=history.length-32 && recent.length<3;n--) {
    const m=history[n]
    if (m.role!=='user' && m.role!=='assistant') continue
    const text=m.content?.filter(b=>b.type==='text' && b.text).map(b=>b.text).join('\n') || ''
    if (!text || (m.role==='user' && agentNotice(text))) continue
    const body=m.role==='user' ? readNote(text).text : text
    if (body===quote) continue
    const line=hint(body,130)
    if (line && !recent.includes(line)) recent.unshift(line)
  }
  const draft=prefix.length>250 ? prefix.slice(-250).replace(/^\S*\s+/,'') : prefix
  return {draft,topic:hint(topic,90),recent,reply:hint(quote,220)}
}
