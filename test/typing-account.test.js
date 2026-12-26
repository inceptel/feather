import test from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {startFilter} from '../services/typing/codex.mjs'

const sample={topic:'Test',recent:[],draft:'Please fix teh spelling',reply:''}
function isolated(t,{account='chatgpt',allowed=true,primary=2,secondary=10,network=false,ephemeral=true}={}) {
  const calls=[]
  let config
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),kill(){this.stdout.end()}})
  function tell(data){child.stdout.write(JSON.stringify(data)+'\n')}
  child.stdin.setEncoding('utf8').on('data',line=>{
    const {id,method,params}=JSON.parse(line)
    if(!id)return
    calls.push({method,params})
    const rateLimits={limitId:'codex',primary:{usedPercent:primary},secondary:{usedPercent:secondary}}
    const result={
      initialize:{},'account/read':{account:{type:account}},
      'account/rateLimits/read':{ordinaryUsageAllowed:allowed,rateLimits},
      'thread/start':{model:params.model,thread:{id:'temp',ephemeral},approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:network}},
      'turn/start':{},'thread/unsubscribe':{},
    }[method]
    assert.ok(result)
    tell({id,result})
    if (method==='turn/start'){
      tell({method:'item/completed',params:{threadId:'temp',item:{type:'agentMessage',text:'Please fix the spelling'}}})
      tell({method:'turn/completed',params:{threadId:'temp',turn:{status:'completed'}}})
    }
  })
  const bot=startFilter({model:'sample-model',cwd:'/empty',launch:(cmd,args,opts)=>{config={cmd,args,opts};return child}})
  t.after(()=>bot.stop())
  return {bot,calls,config,tell}
}

test('no separate credentials, persistent thread or tools are passed to typing checks',async t=>{
  const {bot,calls,config}=isolated(t)
  assert.ok(await bot.ready)
  assert.deepEqual(await bot.correct(sample),[['teh','the']])
  assert.equal(config.cmd,'codex')
  assert.equal(config.opts.cwd,'/empty')
  assert.deepEqual(Object.keys(config.opts.env).sort(),['HOME','LANG','PATH','RUST_LOG','USER'])
  assert.ok(config.args.includes('forced_login_method="chatgpt"'))
  assert.ok(config.args.includes('history.persistence="none"'))
  assert.deepEqual(calls.map(c=>c.method),['initialize','account/read','account/rateLimits/read','thread/start','turn/start','thread/unsubscribe'])
  const start=calls[3].params
  assert.ok(start.ephemeral && start.sandbox==='read-only' && start.approvalPolicy==='never')
  assert.deepEqual(JSON.parse(calls[4].params.input[0].text),sample)
})

test('no draft reaches a model on an API sign-in, unknown or paid-only usage, low allowance, network access or persistent threads',async t=>{
  for (const options of [{account:'apikey'},{allowed:null},{allowed:false},{primary:85},{secondary:92},{network:true},{ephemeral:false}]){
    const {bot,calls}=isolated(t,options)
    await bot.ready
    await assert.rejects(bot.correct(sample))
    assert.ok(!calls.find(c=>c.method==='turn/start'))
    bot.stop()
  }
})
test('a change of account invalidates an already warm filter',async t=>{
  const {bot,calls,tell}=isolated(t)
  assert.ok(await bot.ready)
  tell({method:'account/updated',params:{authMode:'apikey'}})
  await assert.rejects(bot.correct(sample))
  assert.ok(!calls.find(c=>c.method==='thread/start'))
})
