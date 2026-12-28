import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {loadConfig} from '../server/config.js'
import {createJsonState, isRecord} from '../server/state.js'
import {createStreamHub} from '../server/core/stream.js'
import {createChatService} from '../server/core/chats.js'
import {createScheduler} from '../server/core/scheduler.js'
import codex from '../server/harnesses/codex.js'
import {completedCodexJob} from '../server/harnesses/codex-job.js'

const instant = '2026-12-14T13:00:10.389Z'
const ts = Date.parse(instant)
const later = '2026-12-14T13:52:11.929Z'
const record = (type,payload,timestamp=instant) => JSON.stringify({timestamp,type,payload})+'\n'
const developer = (id,role='developer') => record('response_item',{
  type:'message',role,content:[{type:'input_text',text:'[Feather chat '+id+']'}]
})
const done = (started_at=Math.floor(ts/1000)) => record('event_msg',{
  type:'task_complete',turn_id:randomUUID(),last_agent_message:'Verified',started_at,
},later)

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feather-codex-recovery-'))
  const config=loadConfig({HOME:root,FEATHER_STATE_DIR:path.join(root,'state'),FEATHER_DEFAULT_AGENT:'codex'})
  const json=file=>createJsonState({file,defaultValue:{},validate:isRecord})
  const chatsState=json(config.files.chats),receiptsState=json(config.files.receipts)
  const id=randomUUID(), uuid=randomUUID()
  const file=uid=>path.join(config.harness.codexSessionsDir,'rollout-2026-12-13T16-54-05-'+uid+'.jsonl')
  const transcript=file(uuid)
  fs.mkdirSync(path.dirname(transcript),{recursive:true})
  const entry={ownedByV3:true,deferredStart:true,agent:'codex',title:'Series',cwd:root,createdAt:'2026-12-13T15:15:00Z'}
  chatsState.write({[id]:entry})
  const events=[], deliveries=[]
  let chats, alive=true
  const hub=createStreamHub({
    resolveAdapter:()=>codex,resolvePath:sid=>chats.resolveTranscriptPath(sid),
    onMessage:(sid,msg,text)=>{if(msg.turnEnd)events.push([sid,text])},
  })
  chats=createChatService({config,chatsState,receiptsState,streamHub:hub,
    tmuxIsActiveImpl:()=>alive,waitForPaneSettledImpl:async()=>true,
    deliverToTmuxImpl:async(sid,text)=>{deliveries.push([sid,text]);return {submitted:true,observed:true}},
  })
  t.after(()=>{chats.closeWatches();hub.closeAll();fs.rmSync(root,{recursive:true,force:true})})
  return {root,config,chatsState,id,uuid,file,transcript,entry,events,deliveries,hub,chats,end:()=>{alive=false}}
}

test('reconnect an existing terminal without replaying prior completions or reassigning its folder peer',async t=>{
  const {root,config,chatsState,id,uuid,file,transcript,entry,events,hub,chats}=fixture(t)
  const peer=randomUUID(),other=randomUUID()
  chatsState.update(meta=>({...meta,[peer]:{...entry,externalId:other}}))
  fs.writeFileSync(file(other),developer(peer))
  fs.writeFileSync(transcript,developer(id)+done())
  assert.equal(chats.resumeChatProcess(id).alreadyActive,true)
  const meta=chatsState.read()
  assert.equal(meta[id].externalId,uuid)
  assert.equal(meta[id].deferredStart,undefined)
  assert.equal(meta[peer].externalId,other)
  assert.equal(meta[id].cwd,root)
  assert.deepEqual(events,[])
  assert.equal(codex.discoverOnDisk(meta,config).filter(f=>f.id===id).length,1)
  fs.appendFileSync(transcript,done())
  await hub.processFile(transcript,id)
  await hub.processFile(transcript,id)
  assert.deepEqual(events,[[id,'Verified']])
})

test('late first input re-arms discovery after a long empty start, even with a partial first write',async t=>{
  const {chats,id,transcript,uuid,chatsState,events,deliveries,hub}=fixture(t)
  t.mock.timers.enable({apis:['setTimeout']})
  chats.resumeChatProcess(id)
  t.mock.timers.tick(2*60*60*1000)
  assert.equal(chatsState.read()[id].externalId,undefined)
  await chats.sendToChat(id,'do the work once')
  const head=developer(id)
  fs.writeFileSync(transcript,head.slice(0,45))
  t.mock.timers.tick(501)
  assert.equal(chatsState.read()[id].externalId,undefined)
  fs.appendFileSync(transcript,head.slice(45)+done())
  t.mock.timers.tick(501)
  assert.equal(chatsState.read()[id].externalId,uuid)
  assert.deepEqual(deliveries,[[id,'do the work once']])
  await hub.processFile(transcript,id)
  assert.deepEqual(events,[[id,'Verified']])
})

test('ignore spoofed identity, ambiguous records, an archived owner and an existing claim',t=>{
  const {chats,id,file,transcript,uuid,chatsState,entry}=fixture(t)
  const unbound=()=>{
    chats.resumeChatProcess(id)
    assert.equal(chatsState.read()[id].externalId,undefined)
  }
  fs.writeFileSync(transcript,developer(id,'user')+developer(id,'assistant'))
  unbound()
  fs.writeFileSync(transcript,developer(id))
  const twin=file(randomUUID())
  fs.writeFileSync(twin,developer(id))
  unbound()
  fs.unlinkSync(twin)
  chatsState.write({[id]:{...entry,archived:true}})
  unbound()
  chatsState.write({[id]:entry,[randomUUID()]:{...entry,externalId:uuid,archived:true}})
  unbound()
})

test('a stopped deferred chat with an existing transcript resumes instead of starting another process',t=>{
  const {chats,id,uuid,transcript,end}=fixture(t)
  fs.writeFileSync(transcript,developer(id)+done())
  end()
  t.mock.method(codex,'spawn',assert.fail)
  const resume=t.mock.method(codex,'resume',opts=>assert.equal(opts.entry.externalId,uuid))
  chats.resumeChatProcess(id)
  assert.equal(resume.mock.callCount(),1)
})

test('missed-event recovery requires a complete, timely, top-level task completion',t=>{
  const {transcript}=fixture(t)
  const write=content=>{fs.writeFileSync(transcript,content);return completedCodexJob(transcript,instant)}
  assert.equal(write(''),false)
  assert.equal(write(done().trimEnd()),false)
  assert.equal(write(record('response_item',{type:'function_call_output',output:done()})),false)
  assert.equal(write(done(Math.floor(ts/1000)-30)),false)
  assert.equal(write(done().replace(later,'2026-12-14T12:53:00Z')),false)
  assert.equal(write('x'.repeat(600000)+'\n'+done()),true)
  assert.equal(write(done()),true)
})

test('a missed completion survives restart and wins over a timeout without another nudge',t=>{
  const {root,chats,id,transcript}=fixture(t)
  const state=path.join(root,'scheduler.json'),finished=[],nudges=[]
  const run={ruleId:'fixture',kind:'chat',runId:randomUUID(),sessionId:id,startedAt:instant}
  fs.writeFileSync(state,JSON.stringify({rules:{fixture:{id:'fixture',kind:'chat',enabled:false,timeoutMs:5400000}},runtime:{},active:[run]}))
  const scheduler=createScheduler({file:state,runsFile:path.join(root,'runs.jsonl'),logsDir:path.join(root,'log'),
    now:()=>ts+5500000,onRunFinished:r=>finished.push(r),onWrapUpNudge:r=>nudges.push(r),
    runChatRule:assert.fail,
  })
  fs.writeFileSync(transcript,developer(id)+done())
  chats.resumeChatProcess(id)
  scheduler.onSessionTurnEnd(id,'stale completion',{timestamp:'2026-12-14T12:30:00Z'})
  scheduler.onSessionTurnEnd(id,'earlier turn',{timestamp:later,startedAtSeconds:Math.floor(ts/1000)-50})
  assert.equal(finished.length,0)
  scheduler.tick(chats.scheduledStatus)
  scheduler.tick(chats.scheduledStatus)
  assert.deepEqual(finished.map(r=>r.outcome),['done'])
  assert.deepEqual(nudges,[])
})

test('a closed terminal alone is no proof a Codex task finished',t=>{
  const {chats,id,end}=fixture(t)
  end()
  assert.equal(chats.scheduledStatus({sessionId:id,startedAt:instant}),'failed')
})
