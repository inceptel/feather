import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChatMessage } from '../frontend/src/api.ts'
import { quote, readNote, withNote } from '../frontend/src/replies/format.ts'
import { checkedEdits } from '../frontend/src/writing/edits.ts'
import { completed, sample, validSample } from '../frontend/src/writing/window.ts'
import { differences } from '../services/typing/align.mjs'

test('quotes and likes round-trip as feedback without triggering attachment parsing',()=>{
  const body='Reply here'
  const replyTo=quote('one','A [map](/tmp/map) <section> [Attached image: /tmp/ignored.png]')
  assert.ok(!replyTo.text.includes('/tmp/map'))
  assert.equal(quote('two','abc '.repeat(400)).text.length,760)
  const note={replyTo,thumbsUp:[quote('two','The bridge looks good.')],liaison:true as const}
  const text=withNote(body,note)
  assert.equal(withNote(body,{}),body)
  assert.ok(!text.includes('[Attached') && !text.includes('<section>'))
  assert.deepEqual(readNote(text),{text:body,note})
  assert.deepEqual(readNote('<pasted_content id="2">\n'+text+'\n</pasted_content id="2">'),{text:body,note})
  const partial=withNote(body,{replyTo}).slice(0,-1)
  assert.deepEqual(readNote(partial),{text:partial})
  const malformed=withNote(body,{thumbsUp:Array(9).fill(replyTo)})
  assert.deepEqual(readNote(malformed),{text:malformed})
  const unexpected=withNote(body,{replyTo}).replace('"id":','"extra":"retain this","id":')
  assert.deepEqual(readNote(unexpected),{text:unexpected})
})

test('live context omits tools, paths, credentials, notices and old feedback',()=>{
  const item=(text:string)=>({role:'user',content:[{type:'text',text}]} as ChatMessage)
  const history=[
    item('An older message'),item('First hint'),item('Second hint'),item('Third hint'),
    item('[feather-sidecar example 1 job] hello'),item('Please read /tmp/walk'),
    item('Use the login code'),item(withNote('Last hint',{liaison:true})),
    {role:'assistant',content:[{type:'tool_result',text:'Exclude'}]} as ChatMessage,
  ]
  const s=sample('Plain draft','Trip notes',history,'Selected text')
  assert.ok(validSample(s))
  assert.deepEqual(s,{topic:'Trip notes',recent:['Second hint','Third hint','Last hint'],reply:'Selected text',draft:'Plain draft'})
  assert.equal(completed('we are writing an unfinished'),'we are writing an')
  assert.equal(completed('we are reading /tmp/config '),'')
  assert.equal(completed('we are finding the password '),'')
  assert.ok(sample('a word '.repeat(80),'',[]).draft.length<=250)
})

test('dense missed spaces and short transpositions can arrive in one check',()=>{
  const draft='wevcanvfinish teh map thenvwe can walk'
  const pairs=differences(draft,'we can finish the map then we can walk')
  assert.deepEqual(checkedEdits(sample(draft,'',[]),pairs),[
    {start:0,from:'wevcanvfinish',to:'we can finish'},
    {start:draft.indexOf('teh'),from:'teh',to:'the'},
    {start:draft.indexOf('thenvwe'),from:'thenvwe',to:'then we'},
  ])
})

test('reject ambiguous repeats, names, instructions, number changes and inferred negation',()=>{
  for (const [draft,from,to] of [
    ['teh river and teh trail','teh','the'],['Ask Lark for directions','Lark','Park'],
    ['Please senf these','senf','send'],['I will keep this','keep','weep'],
    ['Walk for two hours','two','too'],['arrive on sundsy','sundsy','sunday'],
    ['It is. Yet very easy','is. Yet','is not'],['We will not leave','not','now'],
    ['Some text here','text',''],['Print this','this','the entire report instead'],
  ]) assert.deepEqual(checkedEdits(sample(draft,'Lark',[]),[[from,to]]),[],draft)
  assert.deepEqual(checkedEdits(sample('I cant find it','',[]),[['cant','can’t']]),[{start:2,from:'cant',to:'can’t'}])
})
