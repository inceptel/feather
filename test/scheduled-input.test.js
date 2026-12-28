import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareScheduledCodex } from '../server/harnesses/codex-input.js'
import { deliverToTmux } from '../server/tmux.js'

const id = 'aabbccdd-1111-2222-3333-aabbccddeeff'
const main = '› Ask Codex to do anything\n──────\nGPT-6.3-Astra persistent · ~/projects/series\n← for agents · ? for shortcuts'
const status = '  >_ Session status    \n  Model: Astra\n  ←/→ tabs · ↑/↓/j/k select · c copy all · u usage settings · esc close\n'
const wait = async () => {}

test('a scheduled input closes just the status view, waits for the prompt, then submits once', async () => {
  const screens = ['Loading',status,status,main]
  const commands = []
  const result = await prepareScheduledCodex(id,{capture:()=>screens.shift(),run:args=>commands.push(args),wait})
  assert.deepEqual(commands,[['send-keys','-t','=feather-aabbccdd:','Escape']])
  assert.equal(screens.length,0)
  assert.equal(result.retryEnter,false)
  const actions = []
  const res = await deliverToTmux(id,'one assignment',{
    ...result,maySend:()=>true,captureImpl:()=>main,pasteImpl:()=>actions.push('paste'),
    runImpl:args=>actions.push(args.at(-1)),waitChangeImpl:async()=>false,
  })
  assert.equal(res.observed,false)
  assert.deepEqual(actions,['paste','Enter'])
})

test('scheduled input refuses a draft, question, approval prompt, busy agent, or missing terminal', async () => {
  for (const screen of [null,'','› unsent draft','>_ Session status\nEnter to confirm',
    '› 1. Yes\n2. No\nPress Enter to confirm','› my draft\ntab to queue message',
    '› [Pasted text +20 lines]',main+'\nWorking (4s • esc to interrupt)',
    main+'\nshift+→ main prompt · enter submit',main+'\nshift+← to answer']) {
    await assert.rejects(prepareScheduledCodex(id,{capture:()=>screen,run:assert.fail,wait}),e=>e.status===409||e.status===503)
  }
})

test('a stuck status panel gets at most one Escape, and a stopped run gets no more keys', async () => {
  const keys=[]
  await assert.rejects(prepareScheduledCodex(id,{capture:()=>status,run:x=>keys.push(x.at(-1)),wait}),/main prompt/)
  assert.deepEqual(keys,['Escape'])
  let allowed = true
  const result=await prepareScheduledCodex(id,{maySend:()=>allowed, capture:()=>{allowed=false;return status},run:assert.fail,wait})
  assert.equal(result.cancelled,true)
})
