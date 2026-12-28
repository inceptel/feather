import test from 'node:test'
import assert from 'node:assert/strict'
import { quote, readNote, withNote } from '../frontend/src/replies/format.ts'
import { chatTimeline } from '../frontend/src/lib/chatTimeline.ts'

test('only formatted user messages turn into quotes, and the typed words and marks round-trip',()=>{
  const text='Keep this one.\n\n[Attached file: /tmp/file.txt] (file.txt)'
  const replyTo=quote('test:msg','Look at [the file](/tmp/file.txt), <tag>, then [Attached image: /tmp/pic.png]')
  const note={replyTo,thumbsUp:[quote('another','Great note')]}
  const value=withNote(text,note)
  assert.ok(value.startsWith(text))
  assert.equal(value.includes('[Attached image:'),false)
  assert.equal(value.includes('<tag>'),false)
  assert.deepEqual(readNote(value),{text,note})
  assert.equal(withNote(text,{}),text)
  assert.equal(readNote(value+' after').text,value+' after')
  const msg={uuid:'abc',role:'user' as const,content:[{type:'text' as const,text:value}],timestamp:'2026-01-01'}
  const view=chatTimeline([msg],'claude',new Map())
  assert.equal(view[0].kind,'message')
  assert.deepEqual(view[0].note,note)
  assert.equal(view[0].msg.content[0].text,text)
  assert.equal(view[0],chatTimeline([msg],'claude',new Map(),view)[0])
  const assistant=chatTimeline([{...msg,role:'assistant'}],'codex',new Map())
  assert.equal(assistant[0].kind,'message')
  assert.equal(assistant[0].msg.content[0].text,value)
})

test('malformed context stays plain text, and long replies keep their beginning and end',()=>{
  const r=quote('id','Start '+('word '.repeat(200))+'end')
  assert.ok(r.text.length<=760)
  assert.match(r.text,/^Start .* … .*end$/)
  const bad=withNote('hello',{replyTo:{id:'',text:'not a quote'}})
  assert.deepEqual(readNote(bad),{text:bad})
})

test('Unexpected fields in a pasted quote stay visible as plain text',()=>{
  const item={id:'a',text:'Hi',unrecognized:'extra field'}
  for(const note of [{replyTo:item},{thumbsUp:[item]}]){
    const raw=withNote('hello',note)
    assert.deepEqual(readNote(raw),{text:raw})
  }
})
