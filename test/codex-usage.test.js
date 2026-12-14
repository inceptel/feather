import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {loadConfig} from '../server/config.js'
import {recentCodexQuota} from '../server/core/codex-quota.js'
import {makeUsageReader,readChanges} from '../server/core/usage-reader.js'
import {allAdapters} from '../server/harnesses/index.js'

function fixture(t) {
  const HOME=fs.mkdtempSync(path.join(os.tmpdir(),'usage-'))
  t.after(()=>fs.rmSync(HOME,{recursive:true,force:true}))
  const config=loadConfig({HOME,FEATHER_STATE_DIR:path.join(HOME,'state')})
  const dir=config.harness.codexSessionsDir
  fs.mkdirSync(dir,{recursive:true})
  const file=()=>path.join(dir,'rollout-'+randomUUID()+'.jsonl')
  return {config,file}
}
const timestamp=new Date(Date.now()-1000).toISOString()
const token=(p=81,n=30,limit_id='codex')=>JSON.stringify({timestamp,type:'event_msg',payload:{type:'token_count',
 info:{total_token_usage:{total_tokens:n+5,input_tokens:n,cached_input_tokens:10,output_tokens:5}},
 rate_limits:{limit_id,primary:{used_percent:p,window_minutes:10080,resets_at:1797653200}}}})

test('quota uses recent valid readings only, independent of file order, malformed entries and other limits',async t=>{
  const {config,file}=fixture(t)
  assert.deepEqual((await recentCodexQuota(config)).windows,[])
  fs.writeFileSync(file(), 'X'.repeat(500000)+'\n'+token()+'\n{"broken":"rate_limits"')
  fs.writeFileSync(file(), token(40).replace(timestamp,'2020-12-01T04:30:00Z')+'\n'+token(97,50,'other')+'\n')
  const result=await recentCodexQuota(config)
  assert.equal(result.observedAt,timestamp)
  assert.deepEqual(result.windows,[{name:'7d',utilization:0.81,resetsAt:'2026-12-19T04:06:40.000Z'}])
})
test('concurrent reads share one job, retain deltas across block boundaries, then refresh and expire',async t=>{
  const {config,file}=fixture(t)
  const f=file()
  const start='{"type":"turn_context","payload":{"cwd":"/sample","model":"test"}}\n'
  const first=token()+'\n'
  fs.writeFileSync(f,start+'x'.repeat(2**20-start.length-first.length-8)+'\n'+first+token(82,39))
  const scan=makeUsageReader(config,{read:()=>({})})
  const p=scan()
  assert.equal(p,scan())
  const {events,codexRateLimits}=await p
  assert.deepEqual(events.map(e=>e.input),[20,9])
  assert.equal(events[1].model,'test')
  assert.equal(codexRateLimits.primary.used_percent,82)
  fs.appendFileSync(f,'\n'+token(83,43))
  assert.equal((await scan()).events.at(-1).input,4)
  fs.unlinkSync(f)
  assert.equal((await scan()).events.length,0)
})
test('streamed parsers preserve regular usage, duplicate handling, UTF-8 and unterminated records',async t=>{
  const {file}=fixture(t)
  const claude={timestamp,type:'assistant',message:{id:'b',model:'fable',usage:{input_tokens:3,output_tokens:4}}}
  const fixtures={
    codex:[{type:'session_meta',payload:{cwd:'test-Å'}},JSON.parse(token())],
    claude:[claude,claude],
    omp:[{type:'session',cwd:'sample'},{timestamp,type:'message',message:{role:'assistant',usage:{input:7}}}],
    agy:[{type:'PLANNER_RESPONSE',created_at:timestamp,usage:{prompt_tokens:7}}]
  }
  for(const a of allAdapters()){
    const data=fixtures[a.id].map(x=>JSON.stringify(x)).join('\n')
    const fpath=file()
    fs.writeFileSync(fpath,data)
    const result=[]
    await readChanges([{fpath,id:'unit',adapter:a.id,size:Buffer.byteLength(data),mtimeMs:0}],item=>result.push(item))
    const parsed=a.parseUsage(data,'unit')
    assert.deepEqual(result[0].events,parsed.events||parsed)
    assert.equal(result[0].events.length,1)
  }
})
