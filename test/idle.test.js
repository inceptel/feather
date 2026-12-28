import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { inspectIdle } from '../server/core/idle.js'
import { lastMessageMsFromFile } from '../server/core/stream.js'
import { createChatDiscovery } from '../server/core/chat-discovery.js'
import { killIfStillIdle } from '../server/tmux.js'
import { createKeyedLock } from '../server/sendlock.js'
import codex from '../server/harnesses/codex.js'

const now = Date.parse('2026-12-12T10:26:02Z')
const idleMs = 3600_000
const created = now - 82*60_000
const old = now - 76*60_000
const iso = ms => new Date(ms).toISOString()
const line = (time, type, body) => JSON.stringify({ timestamp: iso(time), type, payload: body })+'\n'
const event = type => line(old, 'event_msg', { type })
const done = event('task_complete')
const started = event('task_started')
const tool = size => line(old, 'response_item', { type: 'function_call_output', output: 'A'.repeat(size) })
const message = time => line(time, 'response_item', { type: 'message', role: 'assistant', content: [] })

function file(t, contents = done, mtime = old, id = randomUUID()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-idle-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  const fpath = path.join(root, 'rollout-2026-12-12T10-03-50-'+id+'.jsonl')
  fs.writeFileSync(fpath, contents)
  fs.utimesSync(fpath, mtime/1000, mtime/1000)
  return fpath
}
const check = (fpath, opts={}) => inspectIdle({ adapter:codex, fpath, created, now, idleMs, ...opts })

test('last visible text buried behind large video frames does not make an active terminal disposable', t => {
  const p = file(t, started+message(now-240_000)+tool(5*1024*1024), now-4200)
  assert.equal(lastMessageMsFromFile(p,codex,0), 0)
  assert.ok(now-created>idleMs)
  assert.deepEqual(check(p), { reap:false, reason:'write' })
})

test('tool and partial writes alone are activity in any harness', t => {
  const p = file(t, done+'{"incomplete":',now-1)
  assert.equal(check(p,{adapter:{}}).reap,false)
  assert.equal(check(file(t,tool(60),now-idleMs)).reap,false)
})

test('a silent render spanning the timeout is protected, including a tool pretending to end a turn', t => {
  const p = file(t,done+started+line(old,'response_item',{ type:'function_call_output',output:done }))
  assert.deepEqual(check(p), {reap:false,reason:'working'})
  assert.equal(check(file(t,started+tool(540000))).reap,false)
  assert.equal(check(file(t,done+event('turn_started'))).reap,false)
})

test('completed and explicitly aborted idle chats can close, even after a resume', t => {
  for (const mark of ['task_complete','turn_complete','turn_aborted']) {
    assert.equal(check(file(t,started+event(mark)+event('token_count'))).reap,true)
  }
  assert.equal(check(file(t,done,created-2_000)).reap,true)
  assert.equal(check(file(t,started,created-2_000)).reap,false)
  assert.equal(check(file(t,started+tool(730000)+done)).reap,true)
})

test('unknown, missing, empty, torn or replaced evidence is insufficient', t => {
  for(const p of [null, file(t,''), file(t,'{oops'),file(t,done+'{"missing":'),file(t,tool(512)),file(t,done+event('user_message'))]) {
    assert.equal(check(p).reap,false)
  }
  const gone=file(t)
  fs.unlinkSync(gone)
  assert.equal(check(gone).reap,false)
  const p = file(t)
  const adapter = { ...codex, turnState(path){fs.appendFileSync(path,started);return 'ended'} }
  assert.deepEqual(check(p,{adapter}),{reap:false,reason:'changed'})
})

test('a recent message with an old mtime, new session or user action still wins', t => {
  const p = file(t,started+message(now-9_000)+done)
  assert.equal(check(p).reason,'message')
  for (const opts of [{created:now-7},{updated:now-20},{idleMs:0},{created:0}]) {
    assert.equal(check(file(t),opts).reap,false)
  }
})

test('the cleanup loop spares active, unowned, standby, protected and unlinked sessions', t=>{
  const id = randomUUID(), root=path.dirname(file(t,started,old,id))
  const state = {[id]:{agent:'codex',ownedByV3:true}}
  const entry=state[id]
  const config={harness:{codexSessionsDir:root},idleMs,reapOwnedOnly:true}
  const {reapIdle} = createChatDiscovery({config,chatsState:{read:()=>state}})
  const kills=[]
  const run = () => reapIdle({active:new Map([[id.slice(0,8),created]]),now,
    dispose:(id,born,cutoff,unchanged)=>unchanged() && !!kills.push([id,born,cutoff])})
  assert.equal(run(),0)
  const p=path.join(root,fs.readdirSync(root)[0])
  fs.appendFileSync(p,done)
  fs.utimesSync(p,old/1000,old/1000)
  for(const extra of [{ownedByV3:false},{standby:true},{autopilot:{enabled:true}},{updatedAt:iso(now-30_000)}]) {
    state[id]={...entry,...extra}
    assert.equal(run(),0)
  }
  state[id]=entry
  assert.deepEqual(kills,[])
  assert.equal(run(),1)
  assert.deepEqual(kills,[[id,created,now-idleMs]])
  fs.unlinkSync(p)
  assert.equal(run(),0)
})

test('tmux verifies the same detached single-pane terminal and both activity clocks', () => {
  const past = created / 1000
  const idle = ['$94', 'feather-fe37de30', past, past, past, 0, 1, 1, 2813]
  const commands = []
  const attempt = (row, unchanged = () => true, response = 'closed\n') =>
    killIfStillIdle('fe37de30-6fb3-4f15-8097-5368fe432bdd', created, now-idleMs, unchanged, args => {
      if (args[0] === 'display-message') return row.join('|')
      commands.push(args)
      return response
    })
  for (const [index, value] of [
    [0,'not-an-id'], [1,'feather-deadbeef'], [2,now/1000], [3,now/1000],
    [4,now/1000], [5,1], [6,2], [7,2], [8,''], [8,'1,1}'], [4,0],
  ]) assert.equal(attempt(idle.with(index,value)),false)
  assert.equal(attempt([], () => true),false)
  assert.equal(attempt(idle, () => false),false)
  assert.deepEqual(commands,[])
  assert.equal(attempt(idle, () => true, ''),false)
  assert.equal(attempt(idle),true)
  assert.deepEqual(commands[1].slice(0,4),['if-shell','-F','-t','$94:'])
  assert.ok(commands[1][4].endsWith(',' + idle.join('|') + '}'))
  assert.match(commands[1][5],/^kill-session -t '\$94' ; display-message -p closed$/)
})

test('a trailing input, incomplete record, recent timestamp or unknown lifecycle prevents cleanup', t => {
  for (const tail of [
    line(old,'response_item',{type:'message',role:'user',content:[]}),
    event('task_started'), event('unknown_marker'), event('user_message'),
    done.trimEnd(), '{"type":"event_msg","payload":{"type":"task_complete"}}\n',
    line(now-5000,'event_msg',{type:'task_complete'}), tool(30),
    line(old,'turn_context',{}), line(old,'compacted',{}),
  ]) {
    assert.equal(check(file(t,done+tail)).reap,false)
  }
  assert.equal(check(file(t,done+event('thread_settings_applied'))).reap,true)
  assert.equal(check(file(t,tool(60)),{adapter:{messageTimestampMs:()=>null}}).reap,false)
  assert.equal(check(file(t,done),{updated:NaN}).reap,false)
})

test('an in-flight send or an ambiguous tmux name protects the session', async t => {
  const id = randomUUID()
  const p = file(t,done,old,id)
  const active = new Map([[id.slice(0,8),created]])
  const state = {[id]:{agent:'codex',ownedByV3:true}}
  const config = {harness:{codexSessionsDir:path.dirname(p)},idleMs,reapOwnedOnly:true}
  const send = createKeyedLock()
  const {reapIdle} = createChatDiscovery({config,chatsState:{read:()=>state},isSending:send.busy})
  const attempt = () => reapIdle({active,now,dispose:(_id,_created,_cutoff,confirm)=>confirm()})
  const pending = send(id,async()=>assert.equal(attempt(),0))
  assert.equal(attempt(),0)
  await pending
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(attempt(),1)
  state[id.slice(0,8)+randomUUID().slice(8)] = {agent:'codex',ownedByV3:false}
  assert.equal(attempt(),0)
})

test('last-moment activity or state changes cancel a pending disposal', t => {
  const id = randomUUID()
  const p = file(t,done,old,id)
  const active = new Map([[id.slice(0,8),created]])
  const state = {[id]:{agent:'codex',ownedByV3:true}}
  const config = {harness:{codexSessionsDir:path.dirname(p)},idleMs,reapOwnedOnly:true}
  const {reapIdle} = createChatDiscovery({config,chatsState:{read:()=>structuredClone(state)}})
  let checks = 0
  const attempt = mutate => reapIdle({active,now,dispose:(_id,_born,_cutoff,confirm)=>{
    checks++
    mutate()
    return confirm()
  }})
  assert.equal(attempt(()=>{state[id].autopilot={enabled:true}}),0)
  delete state[id].autopilot
  assert.equal(attempt(()=>fs.appendFileSync(p,started)),0)
  assert.equal(checks,2)
})
