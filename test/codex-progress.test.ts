import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import codex from '../server/harnesses/codex.js'
import {readLatestMessages} from '../server/core/transcript.js'
import {toolIntentTransition,isFinalAssistantMessage} from '../frontend/src/lib/toolIntentStatus.ts'
import {createScheduler} from '../server/core/scheduler.js'

const timestamp='2026-12-14T20:28:40.275Z'
function message(phase?:string,role='assistant'){
  return JSON.stringify({timestamp,type:'response_item',payload:{
    type:'message',role,phase,content:[{type:'output_text',text:'I checked the first pass.'}],
  }})+'\n'
}
function end(type:string){
  return JSON.stringify({timestamp,type:'event_msg',payload:{type,turn_id:'t1'}})+'\n'
}
test('Codex commentary stays visible and working across both a live update and a refresh',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feather-progress-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=path.join(root,'progress.jsonl')
  const txt=message('commentary'), progress=codex.parseLine(txt)
  assert.equal(isFinalAssistantMessage(progress),false)
  const working=toolIntentTransition(null,progress)
  assert.deepEqual(working,{working:true,status:''})
  fs.writeFileSync(file,txt)
  for(const compact of [false,true]) {
    const page=readLatestMessages(file,codex,1,0,{compact})
    assert.equal(page.working,true)
    assert.equal(page.messages[0].content[0].text,'I checked the first pass.')
    assert.equal(page.messages[0].phase,'commentary')
    assert.equal(page.activeToolIntent,null)
  }
  for(const type of ['turn_aborted','task_aborted','task_complete']){
    const finish=codex.parseLine(end(type))
    assert.equal(!!finish.aborted,type!=='task_complete')
    assert.equal(toolIntentTransition(working,finish).working,false)
    fs.writeFileSync(file,txt+end(type))
    const page=readLatestMessages(file,codex,1)
    assert.equal(page.working,false)
    assert.equal(page.messages.length,1)
  }
})
test('unmarked answers and explicit final answers still clear progress, user text cannot claim a phase',()=>{
  for(const phase of [undefined,'final_answer']){
    const reply=codex.parseLine(message(phase))
    assert.equal(isFinalAssistantMessage(reply),true)
    assert.equal(toolIntentTransition({working:true,status:''},reply).working,false)
  }
  assert.equal(codex.parseLine(message('commentary','user')).phase,undefined)
})
test('a scheduled interruption is recorded as a single failure, never a success',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feather-abort-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=path.join(root,'state.json')
  const run={ruleId:'old',runId:'abc',sessionId:'chat',kind:'chat',startedAt:'2026-12-14T20:27:00Z'}
  fs.writeFileSync(file,JSON.stringify({rules:{old:{id:'old',enabled:false,kind:'chat'}},active:[run],runtime:{}}))
  const scheduler=createScheduler({file,runsFile:path.join(root,'runs.jsonl'),logsDir:path.join(root,'logs'),runChatRule:assert.fail})
  scheduler.onSessionTurnEnd('chat','Earlier commentary',codex.parseLine(end('turn_aborted')))
  scheduler.onSessionTurnEnd('chat','Follow-up',codex.parseLine(end('task_complete')))
  assert.deepEqual(scheduler.recentRuns().map((r:{outcome:string})=>r.outcome),['failed'])
  assert.match(scheduler.recentRuns()[0].detail,/interrupted/)
})
