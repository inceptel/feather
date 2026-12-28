import test from 'node:test'
import assert from 'node:assert/strict'
import { arrangeIcons, candidates, iconGroups, isChatIcon } from '../frontend/src/mobile/chatIcons.ts'
import { INITIAL_PAGE_SIZE } from '../frontend/src/mobile/library.ts'

function session(n: number,title: string) {
  return { id: '00000000-0000-4000-8000-' + String(n).padStart(12,'0'), title, agent:'codex',
    isActive:false, hasFrontPage:false, cwd:'/demo', updatedAt:'2026-01-01', autopilot:null }
}
const assign = (rows: ReturnType<typeof session>[]) => arrangeIcons(rows,new Map(),new Map())

test('Specific title cues distinguish related movie conversations and work outside film', () => {
  const cases = [
    ['An Oscar campaign for animation','Trophy'],['Personalized AI video ideas','Lightbulb'],
    ['Ongoing AI films','Clapperboard'],['Festival project','Ticket'],['Film laurels and status','Award'],
    ['Journal paper revision','FileCheck'],['Review the manuscript','BookOpen'],
    ['AI debate','Speech'],['Feather terminal issue','Feather'],['Short film editing','Scissors'],
    ['Meet the students','GraduationCap'],['A family vacation','Plane'],['W-2 estimate','Calculator'],
  ]
  const results = assign(cases.map(([title],i) => session(i,title)))
  assert.deepEqual([...results.automatic.values()],cases.map(([,icon])=>icon))
  // "law" inside "flawless" and "app" inside "happy" are not cues.
  assert.deepEqual(candidates('id','Flawless and happy'),candidates('id','New chat'))
  assert.deepEqual(candidates('id','# AGENTS.md instructions about film'),candidates('id',''))
})

test('Repeated titles rotate through meaningful shapes and keep them when rows move', () => {
  const title='Film'
  const choices = candidates('any',title)
  const rows = Array.from({length:choices.length+2},(_,i) => session(i,title))
  const result = assign(rows)
  assert.ok(choices.length>=6)
  assert.deepEqual([...result.automatic.values()], [...choices,...choices.slice(0,2)])
  const more = session(999,'Film')
  const flipped = arrangeIcons([more,...rows.toReversed()],result.cache,new Map())
  for (const [id,icon] of result.automatic) assert.equal(flipped.automatic.get(id),icon)
  assert.notEqual(flipped.automatic.get(more.id),flipped.automatic.get(rows.at(-1)!.id))
  const renamed = arrangeIcons([{...more,title:'Festival laurels'}],flipped.cache,new Map())
  assert.equal(renamed.automatic.get(more.id),'Award')
})

test('Existing personal choices are reserved and new icons consider the entire landing page', () => {
  const lead = session(1,'Film')
  const older = session(2,'Film')
  const middle = Array.from({length:INITIAL_PAGE_SIZE-2},(_,i)=>session(i+3,'New chat'))
  const first = assign([older])
  const next = arrangeIcons([lead,...middle,older],first.cache,new Map())
  assert.equal(next.automatic.get(older.id),'Clapperboard')
  assert.equal(next.automatic.get(lead.id),'Film')
  const reserved = arrangeIcons([lead,older],new Map(),new Map([[older.id,'Clapperboard']]))
  assert.equal(reserved.automatic.get(lead.id),'Film')
  const hidden = {...older,archived:true}
  assert.equal(assign([hidden,lead]).automatic.get(lead.id),'Clapperboard')
})

test('Picker names are unique, generic titles use the chat ID, and caches omit title text', () => {
  const all = Object.values(iconGroups).flat()
  assert.equal(new Set(all).size,all.length)
  assert.ok(all.every(isChatIcon))
  for (const bad of [null,'constructor','toString','',123,'<svg>']) assert.equal(isChatIcon(bad),false)
  const rows=Array.from({length:12},(_,i)=>session(i,'Private placeholder'))
  const {automatic,cache}=assign(rows)
  assert.equal(new Set(automatic.values()).size,rows.length)
  assert.ok(!JSON.stringify([...cache]).includes('Private'))
  assert.deepEqual(assign(rows).automatic,automatic)
})
