import {keyDistance} from '../../frontend/src/writing/keyboard.ts'

// The language model can read the entire sentence, but only candidate word
// replacements go back to the editor. Nothing here inserts a standalone
// word, deletes a word, or copies a proposed paragraph into the draft.
const tokens=s=>[...s.matchAll(/[\p{L}\d]+(?:['’][\p{L}\d]+)*/gu)].map(m=>({
  text:m[0],start:m.index,end:m.index+m[0].length
}))

export function differences(draft,answer) {
  if(typeof answer!=='string' || !answer || draft===answer || draft.length>250 ||
      /[\[\]{}`]/.test(answer) ||
      answer.length>320 || Math.abs(draft.length-answer.length)>48)return []
  const a=tokens(draft),b=tokens(answer)
  if(!a.length || !b.length || b.length<a.length || b.length>a.length+18)return []
  // Every original token maps to one or more output tokens. Use keyboard
  // distances to locate boundaries between adjacent merged words. At most
  // 18 extra spaces can be proposed, so only a narrow band is considered.
  const path=Array.from({length:a.length+1},()=>new Map())
  path[0].set(0,{cost:0})
  for(const [i,t] of a.entries()){
    for(const [j,prior] of path[i]){
      for(let k=j;k<Math.min(j+4,b.length);k++){
        if(b.length-k<a.length-i)break
        if(k>j && answer.slice(b[k-1].end,b[k].start)!==' ')break
        const value=answer.slice(b[j].start,b[k].end)
        if(k>j && (value.length>48 || Math.abs(value.length-t.text.length)>5))continue
        const cost=prior.cost+(t.text===value?0:Math.min(5,keyDistance(t.text,value))+.3)
        const dest=path[i+1]
        if(!dest.has(k+1) || dest.get(k+1).cost>cost)dest.set(k+1,{cost,j,value})
      }
    }
  }
  let end=b.length
  const pairs=[]
  for(let i=a.length-1;i>=0;i--){
    const step=path[i+1].get(end)
    if(!step)return []
    const {value,j}=step
    const t=a[i]
    end=j
    if(t.text===value)continue
    // A phone can split a word after a period ("we. An" -> "we can").
    // Only rejoin across the same unchanged leading word on both sides.
    if(i>0 && j>0 && a[i-1].text===b[j-1].text &&
       draft.slice(a[i-1].end,t.start)==='. ' && answer.slice(b[j-1].end,b[j].start)===' '){
      pairs.push([draft.slice(a[i-1].start,t.end),a[i-1].text+' '+value])
    } else {
      pairs.push([t.text,value])
    }
  }
  return pairs.reverse().slice(0,8)
}
