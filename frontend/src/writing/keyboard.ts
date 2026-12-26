// A near miss on the bottom row can stand in for a space. Use the same
// measure on the server and in the composer. It ranks candidates, never
// generates a corrected message.
const keys=new Map<string,[number,number]>()
for(const [y,row] of ['qwertyuiop','asdfghjkl','zxcvbnm'].entries()) {
  for(const [x,c] of [...row].entries()) keys.set(c,[x+[0,.5,1.5][y],y])
}
function cost(typed:string, intended:string) {
  if(typed===intended) return 0
  if(intended===' ') return 'vbnm'.includes(typed) ? .18 : 1.5
  const p=keys.get(typed),q=keys.get(intended)
  return p && q && Math.hypot(p[0]-q[0],p[1]-q[1])<=1.18 ? .4 : 1.2
}
const normalize=(text:string)=>text.toLowerCase().replace(/['’]/g,'')
export function keyDistance(typed:string, intended:string) {
  const a=normalize(typed), b=normalize(intended)
  let older:number[]=[], prev=[0]
  for(const c of b) prev.push(prev.at(-1)!+(c===' '?.6:1))
  for(let i=0;i<a.length;i++){
    const row=[i+1]
    for(let j=0;j<b.length;j++){
      const swap=i && j && a[i]===b[j-1] && a[i-1]===b[j] ? older[j-1]+.55 : Infinity
      row.push(Math.min(swap,prev[j+1]+1,row[j]+(b[j]===' '?.6:1),prev[j]+cost(a[i],b[j])))
    }
    older=prev
    prev=row
  }
  return prev[b.length]
}

// Require support in the keystrokes for each new space. Never split a
// correctly spelled compound into two different words just because it fits.
export function phoneSplit(from:string,to:string) {
  const before=normalize(from), after=normalize(to)
  if (before.includes(' ') || !after.includes(' ') || before.length<4) return false
  if (after.replaceAll(' ','')===before || !/[vbnm]/.test(before)) return false
  if (Math.abs(before.length-after.length)>2 || before[0]!==after[0]) return false
  const oneLetter=after.split(' ').filter(x=>x.length===1)
  if (oneLetter.some(x=>x!=='a' && x!=='i')) return false
  // Bound edits against the complete key sequence, including the spaces.
  return keyDistance(before,after)<=Math.min(3.2,Math.max(1.05,before.length*.21))
}
