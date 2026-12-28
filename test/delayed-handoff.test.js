import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {runFeatherCli} from '../bin/feather-cli'
import {original} from '../bin/lib/handoff.mjs'
import {createSidecarStack} from '../server/core/sidecar-setup.js'
import claude from '../server/harnesses/claude.js'
import {claudeUser,settle} from './sidecar-rig.js'
import {buildSystemPrompt} from '../server/prompts.js'
import {readNote,preference,withNote} from '../frontend/src/replies/format.ts'
import {createPrefsService} from '../server/core/prefs.js'

const driver=randomUUID()
const message=(uuid,text,role='user')=>({uuid,role,content:[{type:'text',text}]})
const phrase='Where is the film? Please leave it private.'
const quote={id:'prev-1',text:'I found a file.'}
const liked={id:'prev-2',text:'I can help.'}
const request=withNote(phrase,{replyTo:quote,thumbsUp:[liked],liaison:true})
const history=[message('old-1','An earlier request'),message('human-2',request),
  message('tool-1','This is a worker tool','assistant'),message('agent','[feather-sidecar group 1 other] "Update"'),
  message('r','[Feather autopilot · iteration 3]\nContinue'),message('setup','# AGENTS.md instructions'),
  {role:'user',uuid:'tool',content:[{type:'tool_result',text:'misleading'}]}]

test('hand off a human message verbatim with the reply target separate from approvals, machine messages and feedback',()=>{
  assert.deepEqual(original(history,'last'),{id:'human-2',text:phrase,inReplyTo:quote})
  assert.deepEqual(original(history,'old-1'),{id:'old-1',text:'An earlier request'})
  assert.throws(()=>original(history,'missing'),/No matching/)
  assert.throws(()=>original(history,'agent'),/No matching/)
  assert.throws(()=>original([message('big','x'.repeat(6500))],'last'),/potentially sensitive/)
  assert.throws(()=>original([message('a','password = example')],'last'),/potentially sensitive/)
  const q={question:'Which version?',answer:'Second.',questionItemId:JSON.stringify(['request_user_input_async','abc',0])}
  const choice='<send_user_message_question_reply>\n'+JSON.stringify([q])+'\n</send_user_message_question_reply>'
  assert.deepEqual(original([message('q',choice)],'last'),{id:'q',answers:[{question:q.question,answer:q.answer}]})
  const wrapped='<pasted_content id="123">\n'+request+'\n</pasted_content id="123">'
  assert.deepEqual(readNote(wrapped),{text:phrase,note:{replyTo:quote,thumbsUp:[liked],liaison:true}})
})

test('two delayed workers run independently, accept steering, send a result to the driver and close separately from it',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-'))
  const media=path.join(dir,'media')
  fs.mkdirSync(media)
  const workers=[],delivered=[],closed=[],finish=[]
  const {sidecar:jobs,deliveries}=createSidecarStack({
    config:{sidecarsDir:dir,defaultAgent:'codex'},isTmuxActive:()=>true,
    chats:{
      createChat:async job=>{workers.push(job);await new Promise(r=>finish.push(r))},
      resolveTranscriptPath:id=>path.join(dir,id+'.jsonl'),resolveAdapter:()=>claude,
      sendToChat:async (id,text,{beforeSend})=>{if(!await beforeSend())return {ok:false}; delivered.push({id,text}); return {ok:true}},
      deleteChat:id=>closed.push(id),
    },
  })
  t.after(()=>{finish.forEach(r=>r());fs.rmSync(dir,{force:true,recursive:true})})
  const fetchImpl=async(url,init={})=>{
    const route=new URL(url).pathname
    const body=init.body && JSON.parse(init.body)
    const parts=route.split('/')
    const group=parts[3]
    function result(value){return new Response(JSON.stringify(value),{status:200})}
    if (!init.method && route==='/api/sessions') return result({sessions:[{id:driver,hasTmux:true}]})
    if (!init.method && route==='/api/sessions/'+driver+'/messages') return result({messages:history})
    if (!init.method && group) return result({group:jobs.getGroup(group),thread:jobs.readThread(group)})
    assert.equal(init.method,'POST')
    if(route==='/api/sidecar') return result(await jobs.createGroup(body))
    if(route==='/api/sidecar/post') return result(jobs.postMessage(body))
    if(parts[4]==='peers') return result(await jobs.addPeer(group,body))
    if(parts[4]==='delete') return result(jobs.deleteGroup(group))
    throw new Error('Unexpected request')
  }
  async function run(session,...args){
    let out='',err=''
    const code=await runFeatherCli(['sidecar',...args],{env:{FEATHER_SESSION_ID:session},fetchImpl,
      stdout:{write:s=>out+=s},stderr:{write:s=>err+=s}})
    assert.equal(code,0,err)
    return out
  }
  const receipt=await run(driver,'spawn','--source','last','--role','find','--agent','codex','--model','model-1','--cwd',dir,'--task','Find the approved master.')
  const [g]=jobs.listGroups()
  assert.ok(receipt.includes(g.id) && receipt.includes('human-2') && !receipt.includes(phrase))
  assert.equal(g.task,'Find the approved master.')
  await run(driver,'add','--group',g.id,'--source','human-2','--role','check','--agent','claude','--model','model-2','--cwd',media,'--task','Check the duration.')
  assert.deepEqual(workers.map(w=>[w.agent,w.model,w.cwd]),[['codex','model-1',dir],['claude','model-2',media]])
  assert.equal(finish.length,2)
  assert.deepEqual(delivered,[])
  finish.forEach(done=>done())
  await settle()
  assert.equal(delivered.length,2)
  for(const [i,w] of workers.entries()) {
    assert.equal(w.openingPrompt,undefined)
    const opening=delivered.find(d=>d.id===w.id).text
    assert.match(opening,/Do not start more workers/)
    assert.ok(opening.includes(phrase))
    assert.ok(opening.includes(i?'Check the duration.':g.task))
    assert.ok(!opening.includes(liked.text) && !opening.includes(preference))
    assert.ok(opening.includes('post --group') && opening.includes('--to driver'))
  }
  delivered.length=0
  await run(driver,'post','--group',g.id,'--to','check','Check the frame rate too.')
  await settle()
  assert.equal(delivered.length,1)
  assert.equal(delivered[0].id,workers[1].id)
  assert.match(delivered[0].text,/frame rate/)
  await run(workers[0].id,'post','--group',g.id,'--to','driver','Found the master.')
  await settle()
  assert.equal(delivered[1].id,driver)
  assert.match(delivered[1].text,/ 2 find\] "Found the master\."$/)
  assert.match(await run(driver,'read','--group',g.id,'--since','1'),/#2 \[find → driver · waiting\]/)
  fs.appendFileSync(path.join(dir,driver+'.jsonl'),claudeUser(delivered[1].text)+'\n')
  await deliveries.tick()
  assert.match(await run(driver,'read','--group',g.id,'--since','1'),/#2 \[find → driver · delivered\]/)
  await assert.rejects(run(workers[0].id,'close','--group',g.id),/Only the active driver/)
  assert.deepEqual(closed,[])
  await run(driver,'close','--group',g.id)
  assert.deepEqual(closed,workers.map(w=>w.id))
  assert.equal(jobs.getGroup(g.id).status,'done')
})

test('saved preference fits the prompt and survives a new direct chat launch',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prefs-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const prefs=createPrefsService({wikiDir:dir})
  const text='a'.repeat(2770)+'\n'+preference+'\nPreserve the rest of the preferences.'
  prefs.write(text)
  const prompt=buildSystemPrompt({id:driver,cwd:dir,wikiDir:dir,userPrefs:prefs.readForPrompt()})
  assert.ok(prompt.includes(preference))
  assert.ok(prompt.includes('Preserve the rest'))
})
