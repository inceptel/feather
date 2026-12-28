import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { createOriginGuard } from '../server/security.js'
import { installTyping } from '../server/core/typing.js'

const draft={topic:'Hiking',draft:'We need teh map',recent:[],reply:''}
async function fixture(t, options={}) {
  const app=express()
  app.use('/api',createOriginGuard().middleware)
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'feather-typing-'))
  let time=0, launches=0, stops=0
  const calls=[]
  const typing=installTyping(app,{
    stateDir,model:'fake',now:()=>time,
    create:({model,cwd})=>{
      assert.equal(model,'fake')
      assert.equal(path.dirname(cwd),stateDir)
      assert.deepEqual(fs.readdirSync(cwd),[])
      launches++
      return {
        closed:()=>false, stop(){stops++},
        async correct(sample,signal){
          calls.push(sample)
          assert.ok(!signal.aborted)
          return [['teh','the'],['need','delete'],['map','not']]
        },
      }
    },
    ...options,
  })
  const server=await new Promise(resolve=>{
    const http=app.listen(0,'127.0.0.1',()=>resolve(http))
  })
  const origin='http://127.0.0.1:'+server.address().port
  const post=(body=draft,headers={})=>fetch(origin+'/api/typing/check',{
    method:'POST',headers:{origin,'Content-Type':'application/json','X-Feather-Typing':'1',...headers},
    body:typeof body==='string'?body:JSON.stringify(body),
  })
  t.after(async()=>{
    typing.close()
    await new Promise(resolve=>server.close(resolve))
    fs.rmSync(stateDir,{recursive:true,force:true})
  })
  return {typing,post,calls,advance(){time+=1100},counts(){return [launches,stops]}}
}

test('absent model and read-only installs cannot launch checks',async t=>{
  for (const options of [{model:''},{readOnly:true}]) {
    const {typing,post,counts}=await fixture(t,options)
    assert.equal(typing.enabled,false)
    assert.equal((await post()).status,404)
    assert.deepEqual(counts(),[0,0])
  }
})

test('origin, content type, length, context and prose checks precede any account lookup',async t=>{
  const {post,counts}=await fixture(t)
  for(const [headers,status] of [
    [{origin:''},403],[{origin:'null'},403],[{origin:'https://example.invalid'},403],
    [{'X-Feather-Typing':'0'},403],[{'Sec-Fetch-Site':'cross-site'},403],[{'Content-Type':'text/plain'},415],
  ]) assert.equal((await post(draft,headers)).status,status)
  for (const body of [
    '{',{}, {...draft,draft:'a'.repeat(251)}, {...draft,extra:true}, {...draft,reply:'open /tmp/sample'},
    {...draft,topic:'use a password'}, {...draft,recent:['a','b','c','d']},
  ]) assert.equal((await post(body)).status,400)
  assert.equal((await post({...draft,draft:'a'.repeat(5000)})).status,413)
  assert.deepEqual(counts(),[0,0])
})

test('the route filters suggestions, throttles repeats, reuses the process and shuts down',async t=>{
  const {typing,post,calls,advance,counts}=await fixture(t)
  const res=await post()
  assert.equal(res.status,200)
  assert.equal(res.headers.get('cache-control'),'no-store')
  assert.deepEqual(await res.json(),{edits:[['teh','the']]})
  assert.equal((await post()).status,429)
  assert.deepEqual(calls,[draft])
  advance()
  assert.equal((await post()).status,200)
  assert.deepEqual(counts(),[1,0])
  typing.close()
  assert.equal((await post()).status,404)
  assert.deepEqual(counts(),[1,1])
})

test('autocorrect keeps supported phone slips and rejects changes to commands', async t => {
  const { post, advance } = await fixture(t, {create: () => ({
    correct: async () => [['is. Joy', 'is not'], ['wevcan', 'we can'], ['send', 'spend'], ['not', 'now']],
    closed: () => false, stop() {},
  })})
  const first = await post({ ...draft, draft:'It is. Joy always easy. I think wevcan finish.' })
  assert.deepEqual(await first.json(), { edits: [['is. Joy', 'is not'], ['wevcan', 'we can']] })
  advance()
  const second = await post({ ...draft, draft:'It is. Joy approved. Do not send.' })
  assert.deepEqual(await second.json(), { edits: [] })
})

test('concurrent checks cannot start a second worker',async t=>{
  let ready,finish
  const waiting=new Promise(resolve=>{ready=resolve})
  const {post,advance}=await fixture(t,{create:()=>({
    correct:()=>new Promise(resolve=>{finish=resolve; ready()}),
    stop(){},
  })})
  const first=post()
  await waiting
  advance()
  assert.equal((await post()).status,429)
  finish([])
  assert.deepEqual(await (await first).json(),{edits:[]})
})
