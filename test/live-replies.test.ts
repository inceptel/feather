import test from 'node:test'
import assert from 'node:assert/strict'
import { boundedText, companion, fileLimit, liveLink, parseRules, shareable } from '../frontend/src/live/protocol.ts'
import { frameCaption, frameLabel, frameName, frameTarget, readyForMessage, registerFrames, timecode } from '../frontend/src/live/frames.ts'
import { chatTimeline } from '../frontend/src/lib/chatTimeline.ts'
import type { ChatMessage } from '../frontend/src/api.ts'

test('live links resolve local pages and movies with a project boundary', () => {
  assert.deepEqual(liveLink('./a b.html','/project'), {path:'/project/a b.html',kind:'html',inProject:true})
  assert.deepEqual(liveLink('/project/movie.MOV','/project/'), {path:'/project/movie.MOV',kind:'video',inProject:true})
  assert.equal(liveLink('../project2/page.html','/project')?.inProject,false)
  assert.equal(liveLink('/project/../film.mp4','/project')?.inProject,false)
  assert.equal(liveLink('/project/film.mp4')?.inProject,false)
  for (const raw of ['../page.html', 'javascript:example.html','https://outside.test/game.html', '//example.org/x.html', '/readme.md', '/a\n.mp4']) {
    assert.equal(liveLink(raw), undefined, raw)
  }
  assert.deepEqual(liveLink('./a%20b#c?.html','/project'), {path:'/project/a%20b#c?.html',kind:'html',inProject:true})
  assert.equal(liveLink('/project/game.html#copy.txt','/project'), undefined)
  assert.equal(liveLink('/project/other%2Fname.mp4','/project')?.path, '/project/other%2Fname.mp4')
  assert.equal(companion('/my page.HTML'), '/my page.live.json')
})

test('settings bind names or score increases to built-in actions only', () => {
  const rules = parseRules('{"on":{"miss":"move-history"},"increases":{"total":"pulse-attach"},"data":{"n":3}}')
  assert.equal(rules.on.get('miss'), 'move-history')
  assert.equal(rules.on.get('constructor'), undefined)
  assert.equal(rules.increases.get('total'), 'pulse-attach')
  assert.deepEqual(rules.data, {n:3})
  for (const raw of ['}{','null','[]','{"on":false}','{"on":{"x":"send"}}','{"increases":{"#btn":"pulse-attach"}}',
    JSON.stringify({on:Object.fromEntries(Array.from({length:33},(_,i) => [i,'move-history']))})]) {
    assert.throws(() => parseRules(raw))
  }
})

test('bounded input includes the size of streamed bytes and supported new attachments', async () => {
  assert.equal(await boundedText(new Response('é'), 2), 'é')
  await assert.rejects(boundedText(new Response('éé'), 3), /too large/)
  await assert.rejects(boundedText(new Response('a',{headers:{'Content-Length':'9'}}), 3), /too large/)
  await assert.rejects(boundedText(new Response(null,{status:404}), 3), /unavailable/)
  assert.ok(shareable({size:fileLimit,type:'image/png',name:'test.png'}))
  assert.ok(shareable({size:9,type:'',name:'test.csv'}))
  assert.ok(!shareable({size:fileLimit+1,type:'text/plain',name:'test.txt'}))
  assert.ok(!shareable({size:3,type:'text/html',name:'test.txt'}))
})

test('unsent frames retain the precise playback time and originating film', () => {
  const frame = {path:'/a folder/First cut.mp4',seconds:3599.9999}
  assert.equal(timecode(frame.seconds), '01:00:00.000')
  assert.equal(timecode(6.7082), '00:00:06.708')
  assert.equal(timecode(3661.01), '01:01:01.010')
  assert.equal(frameName(frame),'First_cut-01-00-00.000.jpg')
  assert.equal(frameLabel(frame),'01:00:00.000 · First cut.mp4')
  assert.equal(frameCaption(frame),'Frame at 01:00:00.000 from /a folder/First cut.mp4')
})

test('a late frame cannot follow the active chat or a replaced composer', async () => {
  const first = {ready:()=>true, accept:()=>true, pending:Promise.resolve(true)}
  const last = {ready:()=>true, accept:()=>true}
  const leave = registerFrames('A',first)
  const pending = readyForMessage('A')
  assert.equal(frameTarget('B'),undefined)
  const close = registerFrames('A',last)
  leave()
  assert.equal(await pending,false)
  assert.equal(frameTarget('A'),last)
  close()
  assert.equal(frameTarget('A'),undefined)
})

test('a fresh assistant reply reuses an unchanged HTML or video message', () => {
  const row = (uuid:string, text:string) => ({uuid,role:'assistant',content:[{type:'text',text}]}) as ChatMessage
  for (const link of ['[Live](./page.html#live)','[Film](/film.webm)']) {
    const before = chatTimeline([row('a',link)],'codex',new Map())
    const after = chatTimeline([row('a',link),row('b','next')],'codex',new Map(),before)
    assert.equal(after[0],before[0])
    assert.notEqual(chatTimeline([row('a','edited')],'codex',new Map(),after)[0],before[0])
  }
})
