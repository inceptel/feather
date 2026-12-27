import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { SessionItem } from '../frontend/src/api.ts'
import { canRoute } from '../frontend/src/quick/match.ts'
import { askIndex, askMatches, withEvidence } from '../frontend/src/quick/askMatch.ts'
import { createChatSnapshotCache } from '../frontend/src/lib/chatCache.ts'

const session=(title:string):SessionItem=>({
  id:randomUUID(),title,agent:'codex',updatedAt:'',cwd:'/projects',isActive:false,hasFrontPage:false,autopilot:null,
})

test('Ask routes a clear title or literal address and preserves the actual question',()=>{
  const trail=session('Juniper field guide')
  const index=askIndex([session('Bridge repairs'),trail,session('Project 3816')])
  const match=(s:string)=>askMatches(s,index).best
  const prompt='Where is the cover for the Juniper field guide?'
  assert.deepEqual(match(prompt),{session:trail,message:prompt})
  assert.deepEqual(match('Juniper field guide: Revise pages 2 to 7.'),{session:trail,message:'Revise pages 2 to 7.'})
  for (const q of ['Juniper field guide','Take me to the Juniper field guide','Open Juniper field guide'])
    assert.deepEqual(match(q),{session:trail,message:''})
  assert.equal(match('project three eight one six: check 9:30')?.message,'check 9:30')
  assert.equal(match('Juniper field guide at 9:30?')?.message,'Juniper field guide at 9:30?')
})

test('no automated workers, archived chats or placeholder titles enter the index',()=>{
  for(const s of [
    {...session('Bridge'),archived:true}, {...session('Bridge'),automated:true},
    {...session('Bridge'),isSidecarPeer:true}, {...session('Bridge'),autopilot:{enabled:true}},
    {...session('Bridge'),id:'short'},session(''),session('New chat'),session('a1b2c3d4'),
  ]) assert.equal(canRoute(s as SessionItem),false)
})

test('duplicates, close spellings, message hits and folder hints need a decision',()=>{
  const a=session('Juniper field guide')
  const b={...session('Rainwear checklist'),cwd:'/projects/glacier'}
  const index=askIndex([a,b])
  const ambiguous=askMatches('Juniper field guide: Bring gloves.',askIndex([a,session(a.title)]))
  assert.equal(ambiguous.best,undefined)
  assert.equal(ambiguous.choices.length,2)
  for(const q of ['Glacier','Junipre','Juniper instead of Rainwear','Juniper\nfield guide']) {
    const result=askMatches(q,index)
    assert.equal(result.best,undefined,q)
    assert.ok(result.choices.length,q)
  }
  const q='Where did we discuss blisters?'
  const result=askMatches(q,index)
  const choices=withEvidence(result,index,[{...a,match:{count:5,snippet:[]}}])
  assert.equal(result.best,undefined)
  assert.deepEqual(choices,[{session:a,message:q,evidence:5}])
  for(const value of ['search /tmp/equipment','password for compass','https://example.invalid','check my private key'])
    assert.deepEqual(askMatches(value,index).terms,[])
  for(const value of ['recovery phrase for cabin','my login code is hidden','sign in at trail.example','curl route'])
    assert.deepEqual(askMatches(value,index).terms,[])
  assert.deepEqual(result.terms,['blister'])
})

test('prefetch can seed one navigation without overwriting the stored history',async()=>{
  const writes:string[]=[]
  const cache=createChatSnapshotCache({getItem:()=>null,setItem:k=>writes.push(k)})
  const snap={messages:[],nextBefore:0,cursor:5,cachedAt:10,hasMore:false}
  cache.prime('sample',snap)
  assert.equal(cache.get('other'),null)
  assert.equal(cache.get('sample'),snap)
  assert.deepEqual(writes,[])
  await Promise.resolve()
  assert.equal(cache.get('sample'),null)
  cache.set('sample',snap)
  cache.prime('sample',{...snap,cursor:4})
  assert.equal(cache.get('sample'),snap)
})
