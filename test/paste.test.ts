import test from 'node:test'
import assert from 'node:assert/strict'
import { extForMime, extractPastedFiles, extractPastedImages, isImageFile } from '../frontend/src/lib/composerUtils.ts'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('isImageFile and extractPastedImages handle empty MIME types, dt.files, and inline HTML data URIs', () => {
  assert.equal(isImageFile({ type: 'image/jpeg', name: 'x' }), true)
  assert.equal(isImageFile({ type: '', name: 'IMG_1234.HEIC' }), true)
  assert.equal(isImageFile({ type: 'text/plain', name: 'notes.txt' }), false)
  assert.equal(isImageFile({ type: 'application/pdf', name: 'contract.pdf' }), false)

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

test('extractPastedFiles accepts PDFs and arbitrary iOS file formats without hijacking plain text paste', () => {
  // PDF copied from iOS Files / Mail alongside a plain-text string item
  const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'hoa-minutes.pdf', { type: 'application/pdf' })
  const dtPdf = {
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'application/pdf', getAsFile: () => pdfFile },
    ],
    files: [],
    getData: (t: string) => t === 'text/plain' ? 'hoa-minutes.pdf' : '',
  } as unknown as DataTransfer
  const gotPdf = extractPastedFiles(dtPdf)
  assert.equal(gotPdf.length, 1)
  assert.equal(gotPdf[0].name, 'hoa-minutes.pdf')
  assert.equal(gotPdf[0].type, 'application/pdf')
  assert.equal(extractPastedImages(dtPdf).length, 0)

  // Unnamed PDF blob from iOS gets clean .pdf extension
  const unnamedPdf = new File([new Uint8Array([1, 2, 3])], '', { type: '' })
  const dtUnnamedPdf = {
    items: [{ kind: 'file', type: 'application/pdf', getAsFile: () => unnamedPdf }],
    files: [],
    getData: () => '',
  } as unknown as DataTransfer
  const gotUnnamed = extractPastedFiles(dtUnnamedPdf)
  assert.equal(gotUnnamed.length, 1)
  assert.match(gotUnnamed[0].name, /^pasted-[a-z0-9]+\.pdf$/)
  assert.equal(gotUnnamed[0].type, 'application/pdf')

  // Arbitrary binary / unknown extension / empty MIME via dt.files fallback
  const stlFile = new File([new Uint8Array([4, 5, 6])], 'bracket-v2.stl', { type: '' })
  const docxFile = new File([new Uint8Array([7, 8])], 'proposal.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  })
  const dtArbitrary = {
    items: [],
    files: [stlFile, docxFile],
    getData: () => '',
  } as unknown as DataTransfer
  const gotArb = extractPastedFiles(dtArbitrary)
  assert.equal(gotArb.length, 2)
  assert.equal(gotArb[0].name, 'bracket-v2.stl')
  assert.equal(gotArb[0].type, 'application/octet-stream')
  assert.equal(gotArb[1].name, 'proposal.docx')
  assert.equal(extForMime(gotArb[1].type), 'docx')

  // Plain prose + rich HTML text paste produces zero files
  const dtTextOnly = {
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'string', type: 'text/html', getAsFile: () => null },
    ],
    files: [],
    getData: (t: string) => t === 'text/plain' ? 'hello world' : '<p>hello world</p>',
  } as unknown as DataTransfer
  assert.equal(extractPastedFiles(dtTextOnly).length, 0)
})
