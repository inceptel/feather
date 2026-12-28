import test from 'node:test'
import assert from 'node:assert/strict'
import { attachSwipe, createScroller, scrollKind } from '../frontend/src/lib/terminalScroll.ts'

function setup(agent, mode = 'session') {
  const sent = []; let opened = 0
  const s = createScroller(scrollKind(agent, mode), { send: k => sent.push(k), openHistory: () => opened++, screen: () => ({ cols: 48, rows: 30, rowHeight: 16 }) })
  return { s, sent, opened: () => opened }
}
test('Claude gets wheel ticks, up and down, and small moves add up', () => {
  const t = setup('claude')
  t.s.move(10); assert.deepEqual(t.sent, [])
  t.s.move(6); assert.deepEqual(t.sent, ['\x1b[<64;24;10M'])
  t.s.move(-32); assert.equal(t.sent[1], '\x1b[<65;24;10M'.repeat(2))
})
test('Codex gets page keys', () => {
  const t = setup('codex')
  t.s.move(200); t.s.move(-200)
  assert.deepEqual(t.sent, ['\x1b[5~', '\x1b[6~'])
})
test('other agents open the saved history, once, only when going back', () => {
  for (const agent of ['agy', 'omp', undefined]) {
    const t = setup(agent)
    t.s.move(-400); assert.equal(t.opened(), 0)
    t.s.move(20); t.s.move(20); assert.equal(t.opened(), 1)
    assert.deepEqual(t.sent, [])
  }
})
test('the shell turns on tmux scrolling once, then uses the wheel', async () => {
  const t = setup(undefined, 'shell')
  t.s.move(80); t.s.move(80)
  await new Promise(r => setTimeout(r, 160))
  t.s.move(80)
  assert.deepEqual(t.sent, ['\x02:', 'set mouse on\r', '\x1b[<64;24;10M'])
})

test('a swipe puts the keyboard away and never brings it up, and a tap still can', () => {
  const on = {}, was = [globalThis.document, globalThis.HTMLElement, globalThis.cancelAnimationFrame]
  let blurred = 0
  class El { blur() { blurred++; document.activeElement = null } }
  const box = new El()
  globalThis.HTMLElement = El; globalThis.document = { activeElement: box }; globalThis.cancelAnimationFrame = () => {}
  try {
    const host = { contains: x => x === box, addEventListener: (n, fn, o) => { on[n] = { fn, o } }, removeEventListener() {} }
    let moved = 0
    attachSwipe(host, px => { moved += px }, () => {}, () => false)
    assert.ok(on.touchend.o.capture, 'runs before the terminal sees the touch')
    const fire = (type, y, at) => { const e = { type, timeStamp: at, touches: y === null ? [] : [{ clientY: y }], stopped: false, preventDefault() {}, stopPropagation() { this.stopped = true } }; on[type].fn(e); return e }
    fire('touchstart', 100, 0); fire('touchmove', 103, 10)
    assert.equal(fire('touchend', null, 20).stopped, false)
    assert.deepEqual([blurred, moved], [0, 0])
    fire('touchstart', 100, 100); fire('touchmove', 160, 110)
    assert.deepEqual([blurred, moved], [1, 60])
    assert.equal(fire('touchend', null, 120).stopped, true)
  } finally { [globalThis.document, globalThis.HTMLElement, globalThis.cancelAnimationFrame] = was }
})
