#!/usr/bin/env node
// Conversation memory: survives a restart, dedupes turns, builds GPT-Live start items, searches, compacts.
// Run: node voice/test/memory.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory } from '../memory.js';

const dir = mkdtempSync(join(tmpdir(), 'voice-mem-'));
let m = createMemory(dir);
m.add('user', 'Talk to the boat chat', { key: 't1' });
m.add('user', 'Talk to the boat chat', { key: 't1' });            // same turn again: kept once
m.add('tool', 'pick_chat({"chat":"boat"}) → Picked Boat outboard watch.');
m.setPicked({ id: '11111111-1111-4111-8111-111111111111', title: 'Boat outboard watch' });
m.add('assistant', 'Talking to the boat chat.', { key: 't2' });
assert.equal(m.size, 3);

m = createMemory(dir);                                              // a restart (a page refresh is the same)
assert.equal(m.size, 3);
assert.equal(m.picked.title, 'Boat outboard watch');
const items = m.initialItems(12, 'The picked chat now is "Boat outboard watch".');
assert.equal(items[0].role, 'developer');
assert.match(items[0].content[0].text, /pick_chat/);
assert.deepEqual(items.slice(1).map(i => [i.role, i.content[0].type]), [['user', 'input_text'], ['assistant', 'output_text']]);
assert.match(m.transcript(), /Allan: Talk to the boat chat/);
assert.equal(m.search('boat talk').length, 2);
assert.equal(m.search('zebra').length, 0);

// Compaction folds old entries into a summary and keeps the newest word for word.
const c = createMemory(mkdtempSync(join(tmpdir(), 'voice-mem-')), { summarize: async (prev, text) => `summary of ${text.split('\n').length} lines` });
for (let i = 0; i < 161; i++) c.add('user', `line ${i}`);
await new Promise(r => setTimeout(r, 50));
assert.equal(c.size, 60);
assert.match(c.transcript(), /summary of 101 lines/);
assert.equal(c.search('line 3').length, 12);                        // the archive still has everything
console.log('memory: all passed');
