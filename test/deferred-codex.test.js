import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createChatService} from '../server/core/chats.js'
import {createJsonState, isRecord} from '../server/state.js'
import {loadConfig} from '../server/config.js'
import codex from '../server/harnesses/codex.js'

function setup(t, ready = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deferred-feather-'))
  t.after(() => fs.rmSync(root, {force:true, recursive:true}))
  const config = loadConfig({HOME:root, FEATHER_STATE_DIR:path.join(root, 'state'), FEATHER_DEFAULT_AGENT:'codex'})
  const state = file => createJsonState({file, defaultValue:{}, validate:isRecord})
  const chatsState = state(config.files.chats), receiptsState = state(config.files.receipts)
  const streamHub = {watchTranscript(){},processFile(){},resetOffset(){},broadcastGlobal(){}}
  let active=false, adopt
  const actions=[]
  t.mock.method(codex, 'spawn', opts => {
    actions.push('start')
    active=true
    adopt=() => opts.onAdopted(opts.id, randomUUID(), path.join(root,'log'))
  })
  t.mock.method(codex, 'resume', opts => { assert.ok(opts.entry.externalId); actions.push('resume'); active=true })
  const restart = () => createChatService({
    config, chatsState, receiptsState, streamHub, tmuxIsActiveImpl:() => active,
    waitForPaneSettledImpl:async () => {actions.push('ready'); return ready},
    deliverToTmuxImpl:async (id, text) => {actions.push(text);return {submitted:true, observed:true}}
  })
  return {restart,root,actions,chatsState,adopt:() => adopt(),end:() => {active=false}}
}

test('an empty Codex chat survives restart and sends only on demand, then resumes the same thread',async t=>{
  const {restart, root, actions, chatsState, adopt, end} = setup(t)
  const a=restart()
  const opts={name:'Editorial team',cwd:root,requestId:randomUUID(),deferredStart:true}
  const {id,agent}=await a.createChat(opts)
  assert.equal(agent,'codex')
  assert.equal((await a.createChat(opts)).id,id)
  assert.deepEqual(actions,[])
  const b=restart()
  assert.equal((await b.sendToChat(id,'canceled',{maySend:()=>false})).cancelled,true)
  assert.equal((await b.sendToChat(id,'offline',{resume:false})).dormant,true)
  assert.deepEqual(actions,[])
  await b.sendToChat(id,'first',{maySend:()=>true})
  assert.deepEqual(actions,['start','ready','first'])
  adopt()
  assert.ok(chatsState.read()[id].externalId)
  assert.ok(!chatsState.read()[id].deferredStart)
  end()
  await restart().sendToChat(id,'second',{maySend:()=>true})
  assert.deepEqual(actions,['start','ready','first','resume','ready','second'])
})
test('deferred chat rejects an opening prompt, other agents, archived chat and a failed start',async t=>{
  const {restart,root,actions,chatsState,end}=setup(t,false)
  const c=restart(), opts={deferredStart:true,cwd:root}
  for(const extra of [{prompt:'hello'},{openingPrompt:'text'},{agent:'claude'},{deferredStart:'true'},{sidecar:{}}]){
    await assert.rejects(c.createChat({...opts,...extra}),/empty Codex/)
  }
  assert.deepEqual(chatsState.read(),{})
  const {id}=await c.createChat(opts)
  await assert.rejects(c.sendToChat(id,'no delivery',{maySend:()=>true}),/did not finish/)
  assert.deepEqual(actions,['start','ready'])
  end()
  chatsState.update(m=>({...m,[id]:{...m[id],archived:true}}))
  assert.throws(()=>c.resumeChatProcess(id),/Unarchive/)
  await assert.rejects(c.sendToChat(id,'late message',{messageId:'quick-guard'}),/archived/)
  assert.deepEqual(actions,['start','ready'])
})
