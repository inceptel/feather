import test from 'node:test'
import assert from 'node:assert/strict'
import { askIndex, askMatches, withEvidence } from '../frontend/src/quick/askMatch.ts'

function chat(n:number,title:string) {
  return {id:'10000000-0000-4000-8000-'+String(n).padStart(12,'0'),
    title, agent:'codex', isActive:false, hasFrontPage:false, cwd:'/projects/new-chat-'+n, updatedAt:'2026-01-01', autopilot:null }
}
const series=chat(1,'Microcomedies and Half Day')
const old=chat(2,'Microcomedies twice weekly home chat')
const origin=chat(3,'Catching up on Feather')
const directory=askIndex([origin,old,chat(4,'Wednesday meetings'),chat(5,'My video overview'),
  chat(6,'Watching a short film'),chat(7,'Museum of Art'),chat(8,'A comedy of errors'),series,
  chat(9,'Check DATA 4270 seminar messages'),chat(10,'Finalize DATA 4270 grading details')])
const find=(raw:string)=>askMatches(raw,directory)

test('Ask finds a title phrase in a natural question, keeping the complete request',()=>{
  for (const raw of [
    'Where is the Half Day Wednesday video with the nose boop that’s not live yet?',
    'I want to find the half day Wednesday video. Can I share one YouTube link?',
    'Half Day, can you check if that film is scheduled?',
    'Is there a separate micro comedy playlist for Half-Day?',
    'Which of the halfday videos is up?','When does the next HALF DAY video go live?',
    'Where is the Half Day film? Go.', 'Where is Half Day? https://example.com/intro',
    'Where is the Half Day video for 12:45?',
  ]) {
    const x=find(raw)
    assert.equal(x.best?.session,series,raw)
    assert.equal(x.best?.message,raw)
  }
  assert.equal(find('Half Day: Leave the release date as it is.').best?.message,'Leave the release date as it is.')
})

test('Ask navigates without sending for a chat name or explicit navigation',()=>{
  for (const raw of ['Half Day','halfday','Go to Half Day','take me back to half day','open the half-day chat','Open Microcomedies and Half Day','Find the Half Day chat']) {
    assert.equal(find(raw).best?.session,series,raw)
    assert.equal(find(raw).best?.message,'',raw)
  }
})

test('Ask keeps ambiguous, fuzzy, common, and incomplete clues as suggestions',()=>{
  for (const raw of ['where is the video?','Microcomedies','micro comedy','Where is that Wednesday short with the nose boop?',
    'Where is our video about Nico at the museum?','microcom','feathre','where is it','4270','42700 messages go','']) {
    assert.equal(find(raw).best,undefined,raw)
  }
  assert.equal(find('feathre').choices[0].session,origin)
  assert.ok(find('micro comedy').choices[0].session.title.startsWith('Microcomedies'))
  const dupe=askIndex([series,{...old,title:series.title}])
  assert.equal(askMatches('Microcomedies and Half Day',dupe).best,undefined)
  const two=askIndex([series,chat(12,'Bird Calls')])
  assert.equal(askMatches('compare Bird Calls and Half Day',two).best,undefined)
})

test('Ask preserves explicit mail shorthand and does not change general numbers',()=>{
  for (const s of ['4270 messages go','four two seven oh messages go','42 70 messages','Messages for 4270, go']) {
    const result=find(s)
    assert.match(result.best?.session.title || '',/seminar/,s)
    assert.match(result.best?.message || '',/Leave any email replies for me to send/,s)
  }
  assert.equal(find('4270: review this').best,undefined)
  assert.ok(find('4270 grading: check 1,200 rows.').best?.message==='check 1,200 rows.')
})

test('Message evidence ranks eligible options, never invents a delivery target or searches private strings',()=>{
  const result=find('Where is the gallery?')
  const hit=(s:ReturnType<typeof chat>,count:number)=>({...s,match:{count,snippet:[]}})
  const picks=withEvidence(result,directory,[hit(origin,1),hit(series,8),hit(chat(30,'Unknown'),22)])
  assert.deepEqual(picks.map(p=>p.session),[series,origin])
  assert.deepEqual(result.terms,['gallery'])
  assert.deepEqual(find('Where is The Gallery?').terms,['the-gallery'])
  assert.deepEqual(find('find “the gallery” for me').terms,['the-gallery'])
  assert.equal(result.best,undefined)
  assert.equal(picks[0].message,'Where is the gallery?')
  assert.equal(withEvidence(find('open the gallery chat'),directory,[hit(series,1)])[0].message,'')
  for(const s of ['email someone@example.org','look for https://example.org','private token words','/tmp/demo/confidential']) assert.deepEqual(find(s).terms,[])
  const index=askIndex([{...series,automated:true},{...old,archived:true},{...origin,isSidecarPeer:true},chat(4,'New chat')])
  assert.equal(index.chats.length,0)
})

test('Ask skips autopilot sessions, preserves navigation and waits for a choice on multiple lines',()=>{
  const trail=chat(28,'Cypress hike')
  const auto={...trail, autopilot:{enabled:true,generation:1,status:'running',iteration:1,objective:'plan',reason:null}}
  assert.deepEqual(askIndex([auto]).chats,[])
  const index=askIndex([{...auto,autopilot:{...auto.autopilot,enabled:false}}])
  assert.equal(askMatches('Open Cypress hike: where are the maps?',index).best?.message,'')
  const multiline=askMatches('Cypress hike: where are the maps?\nBring a compass',index)
  assert.equal(multiline.best,undefined)
  assert.equal(multiline.choices[0].session.id,trail.id)
})

test('Unresolved searches skip private strings and source-like text before requesting terms',()=>{
  for(const s of ['recovery phrase meadow garden','find invoice 3829811','sign in with verification code canyon',
    'www.example.org return route','look at report.xlsx','npm install cypress','how is the trail? user@example.org',
    'follow /mnt/archive','use my private key material','credit card receipt', 'q'.repeat(61)]) {
    assert.deepEqual(find(s).terms,[],s)
  }
  assert.deepEqual(find('Where did we discuss compass?').terms,['compass'])
})
