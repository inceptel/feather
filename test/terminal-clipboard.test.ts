import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createOscFilter,
  extractSelectionIn,
  formatTerminalPaste,
  readClipboardText,
  writeClipboardText,
} from '../frontend/src/lib/terminalClipboard.ts'

test('formatTerminalPaste normalizes CRLF/LF to CR and wraps/sanitizes bracketed paste', () => {
  assert.equal(formatTerminalPaste('', false), '')
  assert.equal(formatTerminalPaste('', true), '')

  // Non-bracketed mode normalizes CRLF and LF to CR
  assert.equal(formatTerminalPaste('echo hi\r\necho bye\n', false), 'echo hi\recho bye\r')

  // Bracketed mode wraps in ESC[200~ ... ESC[201~ and strips embedded paste escapes
  assert.equal(
    formatTerminalPaste('line1\r\nline2\x1b[201~evil\x1b[200~ok', true),
    '\x1b[200~line1\rline2evilok\x1b[201~',
  )
})

test('readClipboardText distinguishes ok, empty, denied, and unavailable clipboards', async () => {
  assert.deepEqual(await readClipboardText(null), { ok: false, text: '', reason: 'unavailable' })
  assert.deepEqual(await readClipboardText({} as Clipboard), { ok: false, text: '', reason: 'unavailable' })

  const okClip = { readText: async () => 'ls -la' }
  assert.deepEqual(await readClipboardText(okClip), { ok: true, text: 'ls -la' })

  const emptyClip = { readText: async () => '' }
  assert.deepEqual(await readClipboardText(emptyClip), { ok: false, text: '', reason: 'empty' })

  const deniedClip = { readText: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) } }
  assert.deepEqual(await readClipboardText(deniedClip), { ok: false, text: '', reason: 'denied' })
})

test('writeClipboardText uses Clipboard API first and falls back to execCommand copy', async () => {
  let written = ''
  const ok = await writeClipboardText('hello', { writeText: async (t: string) => { written = t } })
  assert.equal(ok, true)
  assert.equal(written, 'hello')

  assert.equal(await writeClipboardText('', { writeText: async () => {} }), false)

  // Fallback path when navigator.clipboard.writeText throws
  let appended = false
  let removed = false
  let selectedRange: [number, number] | null = null
  const fakeTa = {
    value: '',
    style: { cssText: '' },
    setAttribute() {},
    select() {},
    setSelectionRange(a: number, b: number) { selectedRange = [a, b] },
    remove() { removed = true },
  }
  const fakeDoc = {
    body: { appendChild() { appended = true } },
    createElement: () => fakeTa,
    execCommand: (cmd: string) => cmd === 'copy',
  } as unknown as Document

  const fallbackOk = await writeClipboardText(
    'fallback-copy',
    { writeText: async () => { throw new Error('blocked') } },
    fakeDoc,
  )
  assert.equal(fallbackOk, true)
  assert.equal(appended, true)
  assert.equal(removed, true)
  assert.equal(fakeTa.value, 'fallback-copy')
  assert.deepEqual(selectedRange, [0, 'fallback-copy'.length])
})

test('extractSelectionIn only returns non-collapsed selections inside the container', () => {
  const insideNode = { id: 'inside' } as unknown as Node
  const outsideNode = { id: 'outside' } as unknown as Node
  const container = { contains: (n: Node | null) => n === insideNode } as unknown as Node

  assert.equal(extractSelectionIn(container, null), '')
  assert.equal(
    extractSelectionIn(container, { isCollapsed: true, rangeCount: 1, anchorNode: insideNode, focusNode: insideNode, toString: () => 'x' } as unknown as Selection),
    '',
  )
  assert.equal(
    extractSelectionIn(container, { isCollapsed: false, rangeCount: 1, anchorNode: outsideNode, focusNode: outsideNode, toString: () => 'nope' } as unknown as Selection),
    '',
  )
  assert.equal(
    extractSelectionIn(container, { isCollapsed: false, rangeCount: 1, anchorNode: insideNode, focusNode: insideNode, toString: () => 'selected text' } as unknown as Selection),
    'selected text',
  )
})

test('createOscFilter strips split OSC 10/11 sequences while keeping normal text and other OSC codes', () => {
  const filter = createOscFilter()
  assert.equal(filter('hello \x1b]10;?'), 'hello ')
  assert.equal(filter('\x07 world \x1b]11;rgb:00/00/00\x1b\\!'), ' world !')
  assert.equal(filter('\x1b]0;title\x07ok'), '\x1b]0;title\x07ok')
})
