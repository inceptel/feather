import test from 'node:test'
import assert from 'node:assert/strict'
import { extractPastedImages, isImageFile, readClipboardMedia } from '../frontend/src/lib/composerUtils.ts'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('isImageFile and extractPastedImages handle empty MIME types, dt.files, and inline HTML data URIs', () => {
  assert.equal(isImageFile({ type: 'image/jpeg', name: 'x' }), true)
  assert.equal(isImageFile({ type: '', name: 'IMG_1234.HEIC' }), true)
  assert.equal(isImageFile({ type: 'text/plain', name: 'notes.txt' }), false)

  // iOS/WebKit item with empty item.type but image filename
  const emptyMimeFile = new File([new Uint8Array([1, 2, 3])], 'screenshot.png', { type: '' })
  const dtEmptyType = {
    items: [{ kind: 'file', type: '', getAsFile: () => emptyMimeFile }],
    files: [],
    getData: () => '',
  } as unknown as DataTransfer
  const got1 = extractPastedImages(dtEmptyType)
  assert.equal(got1.length, 1)
  assert.equal(got1[0].type, 'image/png')
  assert.equal(got1[0].name, 'screenshot.png')

  // Fallback to dt.files when dt.items is empty
  const jpegFile = new File([new Uint8Array([9, 8])], 'photo.jpg', { type: 'image/jpeg' })
  const dtFilesOnly = {
    items: [],
    files: [jpegFile],
    getData: () => '',
  } as unknown as DataTransfer
  const got2 = extractPastedImages(dtFilesOnly)
  assert.equal(got2.length, 1)
  assert.equal(got2[0].name, 'photo.jpg')

  // Fallback to inline HTML <img src="data:image/png;base64,...">
  const dtHtml = {
    items: [{ kind: 'string', type: 'text/html', getAsFile: () => null }],
    files: [],
    getData: (t: string) => t === 'text/html' ? `<img src="data:image/png;base64,${PNG_B64}">` : '',
  } as unknown as DataTransfer
  const got3 = extractPastedImages(dtHtml)
  assert.equal(got3.length, 1)
  assert.equal(got3[0].type, 'image/png')
  assert.ok(got3[0].size > 10)
})

test('readClipboardMedia reads image blobs, falls back to text, and reports permission errors cleanly', async () => {
  const pngBytes = Uint8Array.from(atob(PNG_B64), c => c.charCodeAt(0))
  const imgClip = {
    read: async () => [{
      types: ['text/plain', 'image/png'],
      getType: async (t: string) => new Blob([t === 'image/png' ? pngBytes : 'ignored'], { type: t }),
    }],
  } as unknown as Clipboard
  const rImg = await readClipboardMedia(imgClip)
  assert.equal(rImg.error, null)
  assert.equal(rImg.files.length, 1)
  assert.equal(rImg.files[0].type, 'image/png')

  const txtClip = {
    read: async () => [{
      types: ['text/plain'],
      getType: async () => new Blob(['pasted text'], { type: 'text/plain' }),
    }],
  } as unknown as Clipboard
  const rTxt = await readClipboardMedia(txtClip)
  assert.equal(rTxt.error, null)
  assert.equal(rTxt.files.length, 0)
  assert.equal(rTxt.text, 'pasted text')

  const deniedClip = {
    read: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) },
  } as unknown as Clipboard
  const rDenied = await readClipboardMedia(deniedClip)
  assert.match(rDenied.error || '', /permission denied/i)
})
