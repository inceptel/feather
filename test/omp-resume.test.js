import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setImmediate as flush} from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createChatService} from '../server/core/chats.js'
import {loadConfig} from '../server/config.js'
import {createJsonState, isRecord} from '../server/state.js'
import omp from '../server/harnesses/omp.js'

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-start-'))
  const config = loadConfig({HOME:home, FEATHER_STATE_DIR:path.join(home,'state')})
  const state = file => createJsonState({file,defaultValue:{},validate:isRecord})
  const chatsState = state(config.files.chats), receiptsState = state(config.files.receipts)
  const id = randomUUID()
  chatsState.write({[id]:{agent:'omp',cwd:home,ownedByV3:true}})
  let alive = false
  const waits = [], sent = []
  t.mock.method(omp, 'resume', () => { alive = true })
  t.mock.method(omp, 'waitUntilReady', () => {
    const gate = Promise.withResolvers()
    waits.push(gate)
    return gate.promise
  })
  const chats = createChatService({
    config, chatsState, receiptsState, streamHub:{watchTranscript(){}},
    tmuxIsActiveImpl:() => alive,
    waitForPaneSettledImpl:() => assert.fail('A stable pane alone does not mean OMP is ready'),
    deliverToTmuxImpl:async (sid,text) => { sent.push([sid,text]); return {observed:true} },
  })
  t.after(() => {
    chats.closeWatches()
    fs.rmSync(home,{recursive:true,force:true})
  })
  return {chats,id,sent,waits,receiptsState,stop:() => { alive = false }}
}

test('OMP waits once on resume, retries a timed-out prompt, then deduplicates the receipt',async t=>{
  const {chats,id,sent,waits,receiptsState} = setup(t)
  const send = () => chats.sendToChat(id,'first message',{messageId:'quick-1'})
  const result = send()
  await flush()
  assert.equal(waits.length,1)
  assert.deepEqual(sent,[])
  waits[0].resolve(false)
  await assert.rejects(result,/did not finish starting/)
  assert.deepEqual(receiptsState.read(),{})
  const retry = send()
  await flush()
  assert.equal(waits.length,2)
  assert.deepEqual(sent,[])
  waits[1].resolve(true)
  assert.deepEqual(await retry,await send())
  assert.deepEqual(sent,[[id,'first message']])
})

test('OMP never pastes a pending send into a replacement process still starting',async t=>{
  const {chats,id,sent,waits,receiptsState,stop} = setup(t)
  const resume = () => assert.equal(chats.resumeChatProcess(id).alreadyActive,false)
  resume()
  const send = () => chats.sendToChat(id,'for this session',{messageId:'retry-1'})
  const first = send()
  await flush()
  stop()
  resume()
  assert.equal(waits.length,2)
  waits[0].resolve(true)
  await assert.rejects(first,/did not finish starting/)
  assert.deepEqual(sent,[])
  assert.deepEqual(receiptsState.read(),{})
  const retry = send()
  await flush()
  assert.deepEqual(sent,[])
  waits[1].resolve(true)
  assert.equal((await retry).submitted,true)
  assert.deepEqual(sent,[[id,'for this session']])
})
