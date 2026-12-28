import test from 'node:test'
import assert from 'node:assert/strict'
import { checkedEdits } from '../frontend/src/writing/edits.ts'
import { sample } from '../frontend/src/writing/window.ts'

test('the per-chat helper rejects inferred negation even where phone correction can recover it', () => {
  const part = sample('it is. Joy always easy', '', [])
  const replacement = [['is. Joy', 'is not']]
  assert.deepEqual(checkedEdits(part, replacement, false), [])
  assert.deepEqual(checkedEdits(part, replacement, true), [{start:3, from:'is. Joy', to:'is not'}])
  for (const phone of [false, true]) {
    assert.deepEqual(checkedEdits(sample('it is. Joy approved', '', []), replacement, phone), [])
    assert.deepEqual(checkedEdits(sample('we will not deploy', '', []), [['not','now']], phone), [])
  }
})
