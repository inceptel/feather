import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { codexFooter } from '../server/harnesses/codex-models.js'
import { createModelLookup, recordedModel } from '../server/harnesses/models.js'
import { modelName } from '../frontend/src/lib/modelLabel.ts'

const prompt = '──────────────────\n› Ask Codex to do anything\n──────────────────\n'
const footer = prompt+'  GPT-6.3-Astra persistent · ~/work · Example\n  ? for shortcuts\n'
const id = randomUUID()
const alias = randomUUID()
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'labels-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const config={harness:{codexSessionsDir:path.join(root,'sessions')}}
  const file=path.join(root,'test.jsonl')
  const rows=[{id,entry:{externalId:alias,model:'old-launch-choice'},agent:'codex',fpath:file}]
  const make=(overrides={})=>createModelLookup({
    config, targets:ids=>rows.filter(row=>ids.includes(row.id)), active:()=>new Map(),capture:async()=>new Map(),...overrides,
  })
  return {root,rows,make,file}
}
const live=()=>new Map([[id.slice(0,8),1]])

test('The status line is read below the prompt, never from chat text or a picker',()=>{
  assert.deepEqual(codexFooter('Some output\n'+footer),{model:'gpt-6.3-astra',effort:'persistent',source:'terminal'})
  assert.deepEqual(codexFooter(prompt+' GPT-6.2-Sol xhigh · /tmp'),{model:'gpt-6.2-sol',effort:'xhigh',source:'terminal'})
  assert.equal(codexFooter(prompt+' gpt-5.5 · root').model,'gpt-5.5')
  assert.equal(codexFooter('  GPT-6.3-Astra persistent · in the history'),null)
  assert.equal(codexFooter('  GPT-6.3-Astra persistent · example\n'+prompt+'  press enter to continue'),null)
  assert.equal(codexFooter('  Choose model\n› 1. GPT-6.3-Astra persistent\n  enter select'),null)
  assert.equal(codexFooter(prompt+' GPT-6.3-Astra example · text'),null)
  assert.equal(codexFooter(prompt+' GPT-6.3-Astra persistent private notes'),null)
})

test('Model changes take precedence over the stored launch option, including between turns',async t=>{
  const {root,make}=fixture(t)
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(path.join(root,'state_12.sqlite'))
  t.after(()=>db.close())
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, model TEXT, reasoning_effort TEXT)')
  const set=db.prepare('INSERT OR REPLACE INTO threads VALUES (?,?,?)')
  set.run(alias,'gpt-6.2-sol','medium')
  set.run(id,'different-thread','low')
  let screen=footer
  const get=make({active:live,capture:async ids=>{
    assert.deepEqual(ids,[id])
    return new Map([[id,screen]])
  }})
  assert.deepEqual(await get(id),{[id]:{model:'gpt-6.3-astra',effort:'persistent',source:'terminal'}})
  screen='Select a model'
  assert.deepEqual(await get(id),{[id]:{model:'gpt-6.2-sol',effort:'medium',source:'session'}})
  set.run(alias,'gpt-6.3-astra','xhigh')
  assert.deepEqual(await get(id),{[id]:{model:'gpt-6.3-astra',effort:'xhigh',source:'session'}})
  assert.deepEqual(await make()(id),{[id]:{model:'gpt-6.3-astra',effort:'xhigh',source:'last'}})
  assert.deepEqual(await get(alias),{})
})

test('Transcript fallback handles split lines, unrelated model mentions, partial writes and later settings',async t=>{
  const {make,file}=fixture(t)
  const get=make()
  const record=payload=>JSON.stringify({type:'turn_context',payload})+'\n'
  fs.writeFileSync(file,record({model:'previous'})+record({model:'gpt-6.3-astra',effort:'high'})+
    JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',model:'unrelated',text:'a'.repeat(160000)}})+'\n'+
    '{"type":"turn_context","payload":{"model":"unfinished')
  assert.deepEqual(await get(id),{[id]:{model:'gpt-6.3-astra',effort:'high',source:'last'}})
  fs.appendFileSync(file,'\n'+record({model:'gpt-6.2-sol',effort:'medium'}))
  assert.equal((await get(id))[id].model,'gpt-6.2-sol')
  // An old launch flag alone cannot establish the latest model on a completed thread.
  fs.writeFileSync(file,'{"role":"user","model":"do-not-use"}\n')
  assert.deepEqual(await get(id),{})
})

test('Each harness uses its own model records. Synthetic messages and tool payloads are ignored',()=>{
  assert.deepEqual(recordedModel('claude',{type:'assistant',message:{model:'claude-opus-5-5'},effort:'max'}),
    {model:'claude-opus-5-5',effort:'max',source:'last'})
  assert.equal(recordedModel('claude',{type:'assistant',isSidechain:true,message:{model:'other'}}),null)
  assert.equal(recordedModel('claude',{type:'assistant',message:{model:'<synthetic>'}}),null)
  assert.equal(recordedModel('omp',{type:'message',message:{role:'assistant',model:'provider/gpt-6-astra'}}).model,'provider/gpt-6-astra')
  assert.equal(recordedModel('omp',{type:'message',message:{role:'user',model:'other'}}),null)
  assert.equal(recordedModel('omp',{type:'model_change',model:'gpt-6.2-astra'}).model,'gpt-6.2-astra')
  assert.equal(recordedModel('agy',{type:'PLANNER_RESPONSE',model:'gemini-4-neon-high'}).model,'gemini-4-neon-high')
  assert.equal(recordedModel('codex',{type:'response_item',payload:{model:'other'}}),null)
  assert.equal(recordedModel('codex',{type:'turn_context',payload:{model:'name with private text'}}),null)
})

test('Only known chat IDs are accepted and labels contain no paths or raw terminal text',async t=>{
  const {make}=fixture(t)
  const get=make({active:live,capture:async()=>new Map([[id,footer]])})
  const result=await get(id+','+id)
  assert.deepEqual(Object.keys(result),[id])
  assert.doesNotMatch(JSON.stringify(result),/work|shortcuts|Example/)
  for(const bad of ['',undefined,'../../tmp','x;ls',id+',broken',Array.from({length:49},()=>randomUUID()).join(',')])
    await assert.rejects(get(bad),e=>e.status===400)
  assert.deepEqual(await get(randomUUID()),{})
})

test('Labels preserve model variants and recognizable names',()=>{
  assert.equal(modelName('gpt-6.3-astra'),'GPT-6.3-Astra')
  assert.equal(modelName('openai-codex/gpt-6.2-sol'),'GPT-6.2-Sol')
  assert.equal(modelName('claude-fable-5-2'),'Fable 5.2')
  assert.equal(modelName('claude-opus-4-1-20250805'),'Opus 4.1')
  assert.equal(modelName('provider/custom-1.6b'),'custom-1.6b')
})
