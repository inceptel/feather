import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareCodexMessage } from '../server/harnesses/codex-input.js'
import { deliverToTmux } from '../server/tmux.js'

const id = 'aabbccdd-1111-2222-3333-aabbccddeeff'
const payload = '<send_user_message_question_reply>\n[]\n</send_user_message_question_reply>'
const key = 'question-call_a'
const main = '• Queued follow-up inputs\n  ? 2 questions\n    shift+← to answer\n──────\n› Ask Codex to do anything\n──────\n'
const picker = '• Queued follow-up inputs\n  1 of 2\n  Title?\n › 1. Yes\n   2. Other\n\n  enter submit   ^] skip\n   shift+→ main prompt\n   shift+← next question\n'
const wait = async () => {}

test('Only explicit inline replies use the prompt check and never automatically select an answer', async () => {
  const commands = []
  const deps = { capture:() => main, run:c => commands.push(c), wait }
  assert.equal(await prepareCodexMessage(id,'hello',key,{capture:assert.fail}), undefined)
  assert.equal(await prepareCodexMessage(id,payload,null,{capture:assert.fail}), undefined)
  const opts = await prepareCodexMessage(id,payload,key,deps)
  assert.deepEqual(opts,{retryEnter:false})
  assert.deepEqual(commands,[])
  let pastes = 0
  await deliverToTmux(id,payload,{...opts,captureImpl:deps.capture,runImpl:deps.run,waitChangeImpl:async () => false,
    pasteImpl:() => {pastes++}})
  assert.equal(pastes,1)
  assert.deepEqual(commands,[['send-keys','-t','=feather-aabbccdd:','Enter']])
})

test('Return from a focused queue to the main prompt before sending, preserving all other questions', async () => {
  for (const screen of [picker,picker.replaceAll('\n   shift+', '   shift+')]) {
    const commands = [], snapshots = [screen,screen,main]
    const opts = await prepareCodexMessage(id,payload,key,{capture:() => snapshots.shift(),run:c=>commands.push(c),wait})
    assert.deepEqual(commands,[['send-keys','-t','=feather-aabbccdd:','S-Right']])
    assert.equal(snapshots.length,0)
    assert.equal(opts.retryEnter,false)
  }
})

test('An unavailable, busy or stuck prompt never gets a paste or an Enter', async () => {
  for (const screen of [null,main+'  tab to queue message',picker]) {
    const commands = []
    await assert.rejects(prepareCodexMessage(id,payload,key,{capture:()=>screen,run:c=>commands.push(c),wait}),
      e => e.status===503 || e.status===409)
    assert.deepEqual(commands.map(c=>c.at(-1)),screen === picker ? ['S-Right'] : [])
  }
})

test('Quick send waits for the main prompt and never pastes into a question or approval', async () => {
  const commands = []
  const snapshots = ['Starting…',picker,picker,main]
  const opts = await prepareCodexMessage(id,'continue','quick-1',{
    capture:()=>snapshots.shift(),run:c=>commands.push(c),wait})
  assert.deepEqual(commands,[['send-keys','-t','=feather-aabbccdd:','S-Right']])
  assert.equal(snapshots.length,0)
  assert.equal(opts.retryEnter,false)
  for (const screen of [null,'Loading','› 1. Yes\n2. No\nPress Enter to confirm',main+'tab to queue message\nusage']) {
    await assert.rejects(prepareCodexMessage(id,'hello','quick-2',{capture:()=>screen,run:assert.fail,wait}),
      e => e.status===503 || e.status===409)
  }
})
