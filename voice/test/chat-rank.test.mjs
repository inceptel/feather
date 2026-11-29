#!/usr/bin/env node
// Chat ranking: a chat from 5 minutes ago beats one from 5 days ago. Run: node voice/test/chat-rank.test.mjs
import assert from 'node:assert/strict';
import { recencyBonus, clearlyNewest } from '../chat-rank.js';
const now = Date.parse('2026-11-06T12:00:00Z');
const ago = m => new Date(now - m * 60000).toISOString();
const b = m => recencyBonus(ago(m), now);
assert.ok(b(5) > 16 && b(5) < 17.5, `5 min: ${b(5)}`);
assert.ok(b(60) > b(360) && b(360) > b(1440) && b(1440) > b(7200), 'falls with age');
assert.ok(b(7 * 1440) < 1.2, `7 days: ${b(7 * 1440)}`);
assert.equal(recencyBonus(null, now), 0);
// "voice": the GPT-Live chat (content hit, 6 min) must beat "Jack Dorsey voice model" (title hit, 7 days).
assert.ok(1 + b(6) > 11 + b(10198), 'fresh content hit beats week-old title hit');
// "alexa": "Alexa replacement" (title hit, 28 h) must beat a fresh chat that only mentions Alexa.
assert.ok(11 + b(1680) > 1 + b(8), 'day-old title hit beats fresh content hit');
assert.ok(1 + b(5) > 11 + b(3 * 1440 + 60), 'fresh content hit beats 3-day-old title hit');
// A title hit from today still beats a content hit from today.
assert.ok(11 + b(300) > 1 + b(300), 'same age: title wins');
// "the boat chat": #boat (16 min) vs Boat flipping (4 days) → #boat; two fresh ones stay ambiguous.
const boat = { title: '#boat', updatedAt: ago(16) }, flip = { title: 'Boat flipping', updatedAt: ago(5848) };
assert.equal(clearlyNewest([flip, boat], now), boat);
assert.equal(clearlyNewest([boat, { title: 'Boat 2', updatedAt: ago(40) }], now), null);
assert.equal(clearlyNewest([boat, { title: 'Boat 2', updatedAt: ago(600) }], now), null, 'other match under a day old: ask');
console.log('chat-rank: all passed');
