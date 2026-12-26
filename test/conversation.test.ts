import test from 'node:test'
import assert from 'node:assert/strict'
import { quote, readNote, withNote } from '../frontend/src/replies/format.ts'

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
