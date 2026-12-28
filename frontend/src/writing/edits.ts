import { keyDistance, phoneSplit } from './keyboard.ts'
import type { Sample } from './window.ts'
export type Change = { start:number; from:string; to:string }

// The model can only suggest small replacements. A sample is not permission
// to rewrite the field. Check every edit again in the browser.
const word=/[\p{L}\d'’]/u
const source=/^[a-zA-Z]+(?:['’][a-zA-Z]+)?(?:\.? [a-zA-Z]+(?:['’][a-zA-Z]+)?)?$/
const target=/^[a-zA-Z]+(?:['’][a-zA-Z]+)?(?: [a-zA-Z]+(?:['’][a-zA-Z]+)?){0,3}$/
const protectedTerms=/\b(?:no|never|not|none|cannot|without|avoid|except|unless|must|should|may|stop|keep|cancel|allow|approve|decline|declined|refuse|reject|deny|yes|okay|ok|go|confirm|delete|remove|publish|send|post|buy|sell|pay|deploy|restart|share|sign|schedule|undo|overwrite|replace|all|both|only)\b|n['’]t\b/i
const when=/\b(?:today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b/i
const count=/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/i
const denial=/\b(?:is|are|was|were|do|does|did|has|have|had|ca|wo|could|would|must|should|need|might|ai)n['’]?t\b/i
const guarded=(s:string)=>protectedTerms.test(s) || when.test(s) || count.test(s) || denial.test(s)
const bare=(x:string)=>x.toLowerCase().replace(/[^a-z]/g,'')
function distance(a:string,b:string) {
  let prev=Array.from({length:b.length+1},(_,i)=>i)
  for(let i=0;i<a.length;i++){
    const row=[i+1]
    for(let j=0;j<b.length;j++) row.push(Math.min(row[j]+1,prev[j+1]+1,prev[j]+Number(a[i]!==b[j])))
    prev=row
  }
  return prev[b.length]
}

function plausible(from:string,to:string,left:string,right:string,hints:string,phone:boolean) {
  if (from===to || from.length>48 || to.length>48 || !source.test(from) || !target.test(to)) return false
  const a=bare(from), b=bare(to)
  if (!a || !b || /[A-Z]{2}/.test(from+' '+to)) return false
  // Only restore an apostrophe in an existing negative. Never drop one.
  if (a===b) return denial.test(from) && /^\w+nt$/i.test(from) && /^\w+n['’]t$/i.test(to)
  const split=phoneSplit(from,to)
  if (!split && (Math.abs(a.length-b.length)>3 || to.split(' ').length>2)) return false
  const names:string[]=hints.match(/\b[A-Z][a-z]+\b/g) || []
  const changed=from.split(/\.? /).filter(w=>!to.split(' ').includes(w))
  // A repeated sentence-initial typo can look like a name in recent chat.
  const first=to.split(' ')[0]
  const opener=split && (!left.trim() || /[.!?…]$/.test(left.trimEnd())) &&
    /^(?:I|How|Why|What|Where|When|Which|Who|Is|Can|Could|Do|Did|Are)$/.test(first) &&
    from.length>=7 && from.startsWith(first) && /[vbnm]/.test(from[first.length]) && keyDistance(from,to)<=1.05
  if (!opener && changed.some(w=>names.includes(w))) return false
  // A modal inside a fused question is not an approval. Require evidence
  // for both the modal and the joined pronoun, and keep action verbs guarded.
  const question=split && /^should (?:I|we|you|he|she|they|it) /i.test(to) && /^[vbnm]/i.test(from.slice(6)) &&
    keyDistance(from.slice(0,6),'should')<=.6 && /^\s*\?/.test(right)
  const negative=split && /nt$/i.test(from) && denial.test(to.split(' ').at(-1)!)
  const testTo=question ? to.slice(7) : negative ? to.replace(/n['’]?t$/i,'') : to
  if (guarded(from) || guarded(testTo)) {
    // A very narrow exception for a phone replacement in an adjective
    // phrase, e.g. "is. X always easy". Never reverse an existing negation.
    const missed = from.split('. ')[1]
    const seemsNegative=phone && missed?.length===3 && keyDistance(missed,'not')<=.8 &&
      from.split('. ')[0]+' not'===to && /\b(?:is|it['’]s|that['’]s|was|it is)\.?\s+[a-z]{3}$/i.test(left+' '+from)
      && /\bnot$/i.test(to) && /^ (?:always |very |so |particularly )?(?:easy|simple|obvious|clear|hard|fun)\b/i.test(right)
    if (!seemsNegative || guarded(from) || guarded(to.replace(/\bnot$/i,''))) return false
  }
  if (changed.some(w=>/^[A-Z]/.test(w) && w.length>2 && !/[.!?…]$/.test(left.trimEnd()) && left.trim()
      && !from.includes('. ') && !names.includes(to) && distance(bare(w),b)>1)) return false
  if (/[A-Z]/.test(to.replace(/\bI\b/g,'i').slice(1)) && !names.includes(to)) return false
  if (!from.includes(' ') && to.includes(' ')) return split
  if (from.includes(' ') && to.split(' ').length>2) return false
  const d=distance(a,b)
  if (d<=Math.max(1,Math.floor(a.length/3))) return true
  if (a.length>=3 && d===2 && [...a].sort().join('')===[...b].sort().join('')) return true
  if (/\bnot$/i.test(to) && /\b(?:is|it['’]s|that['’]s|was)\b/i.test(left+' '+from)) return true
  return a.length>=6 && a[0]===b[0] && a.at(-1)===b.at(-1) && d<=a.length/2
}

export function checkedEdits(sample:Sample,values:unknown,phone=true):Change[] {
  const {draft,topic,recent,reply}=sample
  const hints=[topic,reply,...recent].join(' ')
  const out:Change[]=[]
  if (!Array.isArray(values) || values.length>8) return out
  for (const pair of values) {
    if (!Array.isArray(pair) || pair.length!==2 || !pair.every(v=>typeof v==='string' && v)) continue
    const [from,to]=pair
    let at=-1
    for(let i=draft.indexOf(from);i>=0;i=draft.indexOf(from,i+1)){
      if (word.test(draft[i-1]||'') || word.test(draft[i+from.length]||'')) continue
      if (at!==-1) { at=-1;break }
      at=i
    }
    if (at<0) continue
    const left=draft.slice(0,at), right=draft.slice(at+from.length)
    if ((left.match(/["“”]/g)?.length||0)%2 || /[“"]$/.test(left) || /^["”]/.test(right)) continue
    if (!plausible(from,to,left,right,hints,phone)) continue
    if (out.some(e=>at<e.start+e.from.length && at+from.length>e.start)) continue
    out.push({start:at,from,to})
  }
  return out.sort((a,b)=>a.start-b.start)
}
