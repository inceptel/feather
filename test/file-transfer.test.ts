import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canShareFile,
  deliverFile,
  downloadPathFromHref,
  fetchLocalFile,
  isIosTouchDevice,
  mimeForFilename,
  type ShareNavigator,
} from '../frontend/src/lib/fileTransfer.ts'

test('downloadPathFromHref recognizes same-origin /api/file download links only', () => {
  const origin = 'https://feather.example'
  assert.equal(
    downloadPathFromHref('/api/file?path=%2Ftmp%2Fdemo%2Fdoc.pdf&download=1', origin),
    '/tmp/demo/doc.pdf',
  )
  assert.equal(
    downloadPathFromHref('https://feather.example/v3/api/file?path=%2Ftmp%2Fa%20b.zip&download=true', origin),
    '/tmp/a b.zip',
  )
  assert.equal(downloadPathFromHref('/api/file?path=%2Ftmp%2Fdemo%2Fdoc.pdf', origin), null)
  assert.equal(downloadPathFromHref('/api/file?path=%2Ftmp%2Fdemo%2Fdoc.pdf&download=0', origin), null)
  assert.equal(downloadPathFromHref('https://other.example/api/file?path=%2Ftmp%2Fa.pdf&download=1', origin), null)
  assert.equal(downloadPathFromHref('/api/file?path=//etc/passwd&download=1', origin), null)
  assert.equal(downloadPathFromHref('/api/file?path=relative.pdf&download=1', origin), null)
})

test('mimeForFilename and isIosTouchDevice classify common formats and iOS devices', () => {
  assert.equal(mimeForFilename('Print-and-sign.pdf'), 'application/pdf')
  assert.equal(mimeForFilename('archive.ZIP'), 'application/zip')
  assert.equal(mimeForFilename('photo.jpeg'), 'image/jpeg')
  assert.equal(mimeForFilename('unknown.xyz'), 'application/octet-stream')

  assert.equal(isIosTouchDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }), true)
  assert.equal(isIosTouchDevice({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), true)
  assert.equal(isIosTouchDevice({ standalone: true, userAgent: 'Safari' }), true)
  assert.equal(isIosTouchDevice({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 }), false)
  assert.equal(isIosTouchDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15)' }), false)
})

test('deliverFile uses native Web Share with real File on iOS and handles cancel / user-activation retry', async () => {
  const file = new File([new Uint8Array([37, 80, 68, 70])], 'Print-and-sign.pdf', { type: 'application/pdf' })
  let sharedData: ShareData | null = null
  const iosNav: ShareNavigator = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    standalone: true,
    canShare: data => Boolean(data?.files?.length === 1 && data.files[0].type === 'application/pdf'),
    share: async data => { sharedData = data },
  }
  assert.equal(canShareFile(file, iosNav), true)
  assert.equal(await deliverFile(file, { nav: iosNav }), 'shared')
  assert.equal(sharedData?.files?.[0].name, 'Print-and-sign.pdf')

  const cancelNav: ShareNavigator = {
    ...iosNav,
    share: async () => { throw Object.assign(new Error('cancelled'), { name: 'AbortError' }) },
  }
  assert.equal(await deliverFile(file, { nav: cancelNav }), 'cancelled')

  const expiredNav: ShareNavigator = {
    ...iosNav,
    share: async () => { throw Object.assign(new Error('gesture expired'), { name: 'NotAllowedError' }) },
  }
  assert.equal(await deliverFile(file, { nav: expiredNav }), 'needs-tap')
})

test('deliverFile falls back to blob download on desktop browsers', async () => {
  const file = new File(['hello'], 'notes.pdf', { type: 'application/pdf' })
  const desktopNav: ShareNavigator = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux', maxTouchPoints: 0 }
  let downloaded: { name: string; size: number } | null = null
  const outcome = await deliverFile(file, {
    nav: desktopNav,
    download: (blob, name) => { downloaded = { name, size: blob.size } },
  })
  assert.equal(outcome, 'downloaded')
  assert.deepEqual(downloaded, { name: 'notes.pdf', size: 5 })
})

test('fetchLocalFile preserves filename and infers PDF MIME when server sends octet-stream', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    assert.ok(String(input).includes('download=1'))
    return new Response(new Uint8Array([37, 80, 68, 70]), {
      status: 200,
      headers: { 'Content-Type': 'application/octet-stream' },
    })
  }
  const file = await fetchLocalFile('/tmp/Print-and-sign.pdf', 'Print-and-sign.pdf', fakeFetch)
  assert.equal(file.name, 'Print-and-sign.pdf')
  assert.equal(file.type, 'application/pdf')
  assert.equal(file.size, 4)
})
