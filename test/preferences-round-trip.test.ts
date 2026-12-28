import test from 'node:test'
import assert from 'node:assert/strict'
import {helperPreferenceText, preference, quote, readNote, withNote} from '../frontend/src/replies/format.ts'

test('sidecar preferences preserve their exact wording with or without a quote',()=>{
  for (const [liaison,wording] of [[true,preference],['helper',helperPreferenceText]] as const) {
    for (const attrs of [{},{replyTo:quote('original','Which path?')}]) {
      const note={liaison,...attrs}
      const text='Try the blue path.'
      const message=withNote(text,note)
      assert.ok(message.endsWith(wording))
      assert.deepEqual(readNote(message),{text,note})
      assert.equal(withNote(text,readNote(message).note!),message)
    }
  }
})
