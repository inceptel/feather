import test from 'node:test'
import assert from 'node:assert/strict'
import { matchChats, prepareDirectory } from '../frontend/src/quick/match.ts'
import { readPhrase } from '../frontend/src/quick/phrase.ts'

function chat(n: number,title: string) {
  return { id:'10000000-0000-4000-8000-'+String(n).padStart(12,'0'),
    title, agent:'codex', isActive:false, hasFrontPage:false, cwd:'/demo', updatedAt:'2026-01-01', autopilot:null }
}
const mail = chat(1,'Check DATA 4270 Seminar Messages')
const grade = chat(2,'Finalize DATA 4270 grading details')
const writer = chat(3,'Robin revision')
const extra = Array.from({length:28},(_,i)=>chat(i+10,'Trip number '+i))
const directory = prepareDirectory([mail,writer,...extra,grade,chat(4,'Oscar animation')])
const find = (input:string) => matchChats(input,directory)
const outgoing = 'More messages came in. Please check what’s new and continue where we left off. Leave any email replies for me to send.'

test('Short spoken or typed requests distinguish messages from grading, including dictated numbers',()=>{
  for (const raw of [
    '4270 messages','4270 messages, go', '4270, messages, go','4,270 messages. Go.',
    'Data 4270 messages go', 'DATA4270 messages','Check my 4270 messages',
    'forty-two seventy messages go','42 70 more messages go','4 2 7 0 new messages go',
    'Four two seven oh. Messages, go.', 'Four thousand two hundred and seventy messages go',
    'Tell the chat for 4270 some more messages came in.', 'Messages for 4270, go',
    '4270 messages please go', '4270 check student messages, go!',
  ]) {
    const {best} = find(raw)
    assert.equal(best?.to.s.id,mail.id,raw)
    assert.equal(best?.message,outgoing,raw)
  }
  assert.equal(find('4270 new emails go').best?.to.s.id,mail.id)
  assert.match(find('4270 new emails go').best!.message,/More emails/)
  assert.equal(find('Data 4270: more messages came in. Do some more work.').best?.to.s.id,mail.id)
  // The number that happens to be part of a longer code is different.
  assert.equal(find('42700 messages go').options.length,0)
  assert.equal(find('427 messages go').options.length,0)
})

test('Ambiguity is resolved by the user. Recency ranks choices but never grants permission to send',()=>{
  for (const raw of ['4270','4270 go','4270: what’s new?', '4270 grading messages, go']) {
    const {best,options}=find(raw)
    assert.equal(best,undefined,raw)
    assert.deepEqual(options.map(x=>x.to.s.id),[mail.id,grade.id])
  }
  assert.equal(find('4270').options[0].message,'')
  assert.equal(find('4270 go').options[0].message,'Please continue where we left off.')
  const duplicate = prepareDirectory([mail,...extra,chat(100,'4270 emails')])
  assert.equal(matchChats('4270 messages go',duplicate).best,undefined)
  const hidden = [
    {...mail, archived:true},{...mail,isSidecarPeer:true},{...writer,automated:true},
    {...writer,id:'not-a-feather-id'}, chat(7,'New chat'),chat(8,'# AGENTS.md instructions'),
  ]
  assert.equal(prepareDirectory(hidden).length,0)
})

test('Specific older chats and names work without opening transcripts and keep the directive intact',()=>{
  const older=find('4270 grading: check messages about the final.').best!
  assert.equal(older.to.s.id,grade.id)
  assert.equal(older.message,'check messages about the final.')
  assert.equal(find('Oscar go').best?.message,'Please continue where we left off.')
  assert.equal(find('Robin').best?.message,'')
  for (const [raw,expected] of [
    ['Tell Robin to check the latest response','check the latest response'],
    ['Robin: Does it start at 4:30?','Does it start at 4:30?'],
    ['Robin: messages','messages'],
    ['Robin, please let it go','please let it go'],
    ['Robin check https://example.org/case?id=4270','check https://example.org/case?id=4270'],
    ['Robin: use 4,270 and 42 70 verbatim. Go.','use 4,270 and 42 70 verbatim.'],
    ['Robin what time is it? Go!','what time is it?'],
  ]) assert.equal(find(raw).best?.message,expected,raw)
})

test('A partial name, typo, generic topic or text with no destination cannot authorize a dispatch',()=>{
  for (const raw of ['Rob update me','Robni go','Robinx go','Robinette go','go','new messages go','unknown 4270 messages',''])
    assert.equal(find(raw).best,undefined,raw)
  assert.equal(find('Robni go').options[0].to.s.id,writer.id)
  const weak=prepareDirectory([chat(99,'My video file for 2026')])
  for (const raw of ['video go','file go','2026 go']) assert.equal(matchChats(raw,weak).best,undefined)
  for (const raw of ['Robin, let it go','Robin I have to go', 'Robin, should I go?', 'Go', '4270 messages', '4270 go ahead'])
    assert.equal(readPhrase(raw).go,false,raw)
  for (const raw of ['4270 messages, go','4270 messages. Go!', 'Robin check the file. GO.']) assert.equal(readPhrase(raw).go,true,raw)
})
