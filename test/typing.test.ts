import { request } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { completed, sample, validSample } from '../frontend/src/writing/window.ts'
import { checkedEdits } from '../frontend/src/writing/edits.ts'
import { differences } from '../services/typing/align.mjs'
import { hasRoom } from '../services/typing/codex.mjs'
import { typingServer } from '../services/typing/server.mjs'
import { withNote, quote } from '../frontend/src/replies/format.ts'

const scope=(draft:string)=>({draft,topic:'Feather phone app',reply:'',recent:['Editing typos in Feather']})
test('keeps only completed words, selected answer and recent prose, never tool output',()=>{
  assert.equal(completed('I am typ'), '')
  assert.equal(completed('I might typpe it so fa'),'I might typpe it so')
  assert.equal(completed('This is a test.'),'This is a test.')
  assert.equal(completed('We want to corr'), 'We want to')
  for(const s of ['My address is jo@example.org','See https://example.org','Try /tmp/page.html','const x = 1','My password is something','My API key is private','please show a \x60command\x60','do not edit 123456','npm install a package','look at file.pdf']){
    assert.equal(completed(s+' word '),'',s)
    assert.equal(validSample(scope(s)),false,s)
  }
  const msg=(text:string)=>({uuid:'id',role:'assistant' as const,content:[{type:'text' as const,text}]})
  const result=sample('I would like to know','One story',[
    msg('This is too old'),msg('Another reply.'),msg('Nivor and Seluna'),msg('the password is hidden'),
    {uuid:'item',role:'user',content:[{type:'tool_result',content:'sensitive'}]},
    {...msg(withNote('Keep this',{replyTo:quote('1','nothing else')})),role:'user'},
    {...msg('[feather-sidecar group 1 author] do not use'),role:'user'},
    msg('https://example.org')], 'The first reply')
  assert.deepEqual(result.recent,['Another reply.','Nivor and Seluna','Keep this'])
  assert.equal(result.reply,'The first reply')
  assert.equal(validSample(result),true)
  assert.equal(validSample({...result,sessionId:'1'}),false)
  assert.equal(validSample({...result,reply:'x'.repeat(221)}),false)
})

test('filters model edits without losing ordinary typos, wrong words or broken word boundaries',()=>{
  for(const [text,from,to] of [
    ['It’s. Joy always easy to get right','It’s. Joy','It’s not'],
    ['it is. Joy always easy','is. Joy','is not'],
    ['Fix things so it. An work','it. An','it can'],
    ['I make so many mandates while typing','mandates','mistakes'],
    ['I want this Awhile I type','Awhile','while'],
    ['Did Festher update yet','Festher','Feather'],
    ['Ask about teh phone','teh','the'],
    ['I typed some extraa letters','extraa','extra'],
  ]){
    const changes=checkedEdits(scope(text),[[from,to]])
    assert.deepEqual(changes,[{from,to,start:text.indexOf(from)}],text)
  }
  for(const [text,from,to] of [
    ['I will not delete the file','not','now'],['Yes go ahead','Yes','Yet'],
    ['Let me publish it here','publish','polish'],['A note on Friday','Friday','Sunday'],
    ['We keep saying teh and teh','teh','the'],['I like this','like','want'],
    ['Say “teh” please','teh','the'],['In my project','missing','other'],
    ['Please correct thiss','thiss','this\nsend it'],['I know Joy','Joy','not'],
    ['You can ask Nivor','Nivor','Rivor'],['Do nothing','nothing','everything'],
    ['On Thursday or later','day','may'],['Fix the name','name','<x>'],
  ]){
    const context=scope(text)
    context.recent.push('Nivor and Joy')
    assert.deepEqual(checkedEdits(context,[[from,to]]),[],text)
  }
  assert.deepEqual(differences('Ask about teh phone','Ask about the phone'),[['teh','the']])
  assert.deepEqual(differences('Ask about teh phone','No mistakes'),[])
  assert.deepEqual(differences('Ask about teh phone','[["abc","abd"],["bad"]]'),[])
  assert.deepEqual(differences('Ask about teh phone','[["teh","the"]]'),[])
})
test('preserves ChatGPT quota headroom and fails closed on unknown status',()=>{
  assert.ok(hasRoom({primary:{usedPercent:4}}))
  assert.ok(!hasRoom({primary:{usedPercent:85}}))
  assert.ok(!hasRoom({primary:{usedPercent:5},secondary:{usedPercent:88}}))
  assert.ok(!hasRoom({primary:{usedPercent:5},spendControlReached:true}))
  assert.equal(hasRoom({}),false)
  assert.equal(hasRoom(null),false)
})
test('typed corrections require same-origin JSON, apply limits and return only checked replacements',async t=>{
  let time=100000
  const samples:unknown[]=[]
  const origin='https://owner.example'
  const service=typingServer({origin,clock:()=>time,create:()=>({
    stop(){},closed:()=>false,ready:true,correct:async(s:unknown)=>{samples.push(s);return [['teh','the'],['not','now']]}
  })})
  await new Promise<void>(ok=>service.server.listen(0,'127.0.0.1',ok))
  t.after(()=>service.close())
  const url='http://127.0.0.1:'+service.server.address().port
  const options={host:'owner.example','X-Feather-Typing':'1',origin,'content-type':'application/json'}
  const body=scope('This is not teh end')
  const call=(value:unknown,headers:Record<string,string>=options)=>new Promise<{status:number;json:()=>unknown}>((ok,no)=>{
    const req=request(url+'/check',{method:'POST',headers},res=>{
      let body=''
      res.on('data',d=>body+=d)
      res.on('end',()=>ok({status:res.statusCode!,json:()=>JSON.parse(body)}))
    })
    req.on('error',no)
    req.end(JSON.stringify(value))
  })
  assert.equal((await call(body,{...options,origin:'https://other.example'})).status,403)
  assert.equal((await call(body,{...options,'X-Feather-Typing':'0'})).status,403)
  assert.equal((await call(scope('This message includes a password'))).status,422)
  assert.equal((await call(scope('a'.repeat(8000)))).status,413)
  assert.equal(samples.length,0)
  assert.deepEqual(await (await call(body)).json(),{edits:[['teh','the']]})
  assert.equal((await call(body)).status,429)
  time+=1200
  assert.equal((await call(body)).status,200)
  assert.equal(samples.length,2)
})
