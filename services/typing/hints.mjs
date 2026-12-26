// Optional, server-local spellings. Suggest a plausible way to read a run
// of phone keystrokes to the model. Never insert dictionary matches directly.
import {readFileSync} from 'node:fs'

function dictionary(){
  try{
    const rows=readFileSync('/usr/share/hunspell/en_US.dic','utf8').split('\n')
    return new Set(rows.map(line=>line.split('/')[0]).filter(w=>/^[a-z]{3,}$/.test(w)))
  }catch(error){
    if(error.code!=='ENOENT') console.warn('[typing] keyboard hints unavailable')
    return new Set()
  }
}
const words=dictionary()
const short=new Set('a i am an as at be by do go he if in is it me my no of on or so to up us we'.split(' '))
const rows=['qwertyuiop','asdfghjkl','zxcvbnm']
function shift(c,by) {
  const row=rows.find(row=>row.includes(c))
  return row && row[row.indexOf(c)+by]
}
function spellings(part){
  if (short.has(part)) return [{word:part==='i'?'I':part,score:0}]
  if (part.length<3) return []
  const results=words.has(part)?[{word:part,score:0}]:[]
  // One slip or a thumb drifting by one column for consecutive letters.
  for(const by of [-1,1]) for(let i=0;i<part.length;i++){
    let chunk=''
    for(let n=i;n<Math.min(i+3,part.length);n++){
      const c=shift(part[n],by)
      if(!c)break
      chunk+=c
      const word=part.slice(0,i)+chunk+part.slice(n+1)
      if(words.has(word)) results.push({word,score:1+.16*(n-i)})
    }
  }
  return results.sort((a,b)=>a.score-b.score).slice(0,5)
}

export function readings(token){
  const key=token.toLowerCase()
  if(!words.size || key.length<6 || key.length>25 || words.has(key) || !/[vbnm]/.test(key))return []
  const choices=new Map()
  function parts(start){
    if(choices.has(start))return choices.get(start)
    const result=[]
    for(let i=start+1;i<=key.length;i++){
      const last=i===key.length
      if(!last && !'vbnm'.includes(key[i])) continue
      if(last && !start)continue
      const options=spellings(key.slice(start,i))
      for(const {word,score} of options){
        if(last)result.push({value:word,score})
        else for(const rest of parts(i+1)){
          const total=score+rest.score+.32
          if(total<=3 && rest.value.split(' ').length<=3)result.push({value:word+' '+rest.value,score:total})
        }
      }
    }
    const best=result.sort((a,b)=>a.score-b.score).slice(0,6)
    choices.set(start,best)
    return best
  }
  const matches=parts(0)
  if(!matches.length)return []
  return matches.filter(o=>o.score<=matches[0].score+.6).map(o=>o.value)
}
export function withHints(sample){
  const hints=[]
  for(const match of sample.draft.matchAll(/\b[a-zA-Z]{6,25}\b/g)){
    if (hints.length>=5)break
    const alternatives=readings(match[0])
    if(alternatives.length && !alternatives.every(v=>v.toLowerCase().replace(/ /g,'n')===match[0].toLowerCase()))hints.push([match[0],alternatives])
  }
  return hints.length ? {...sample,keyboard:hints} : sample
}
