import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dedupeImages,
  excludeImagesByKey,
  extractImagesFromText,
  extractImagesFromToolBlocks,
  resolveImageItem,
} from '../frontend/src/lib/mediaExtract.ts'
import { isImageFilePath, toolImagePath, toolOutputDisplay } from '../frontend/src/lib/tools.ts'

test('isImageFilePath and toolImagePath detect Read, read_file, and view_image across image formats', () => {
  for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico', 'heic', 'heif']) {
    assert.equal(isImageFilePath(`/tmp/pic.${ext}`), true, `expected .${ext} to be image`)
    assert.equal(isImageFilePath(`/tmp/pic.${ext.toUpperCase()}?v=2#top`), true, `expected .${ext.toUpperCase()} with query to be image`)
  }
  assert.equal(isImageFilePath('/tmp/code.ts'), false)
  assert.equal(isImageFilePath('/tmp/notes.md'), false)

  // Read / read_file / default_api:read_file on image files
  assert.equal(toolImagePath('Read', { file_path: '/home/user/cat.png' }), '/home/user/cat.png')
  assert.equal(toolImagePath('default_api:read_file', { Path: '/home/user/render.jpg' }), '/home/user/render.jpg')
  assert.equal(toolImagePath('read', { path: '~/photos/shot.webp' }), '~/photos/shot.webp')
  assert.equal(toolImagePath('read', { path: 'charts/out.png' }, '/home/user/proj'), '/home/user/proj/charts/out.png')
  assert.equal(toolImagePath('Read', { file_path: '/home/user/app.ts' }), null, 'non-image Read must stay null')

  // view_image still works even without cwd
  assert.equal(toolImagePath('view_image', { path: '/tmp/shot.png' }), '/tmp/shot.png')
  assert.equal(toolImagePath('Bash', { path: '/tmp/shot.png' }), null)
})

test('extractImagesFromText catches markdown images, image links, inline code, bare paths, file://, https://, and attachments in order', () => {
  const md = [
    '[Attached image: /home/user/uploads/0-input.png]',
    'Here is ![Hero](/home/user/out/1-hero.jpg) and a link [Preview](file:///home/user/out/2-preview.webp).',
    'Relative link: [Diagram](figs/3-diagram.svg) and non-image [Spec](/home/user/spec.md).',
    'Inline code `/home/user/out/4-code.gif` and bare path /home/user/out/5-bare.png.',
    'External URL: https://example.com/6-remote.jpeg?w=800 and [CDN](https://cdn.example.com/7-cdn.avif).',
    '```',
    '/home/user/out/ignored-in-fenced-code.png',
    '![ignored](/home/user/out/ignored-md.png)',
    '```',
  ].join('\n')

  const imgs = extractImagesFromText(md, '/home/user/proj')
  assert.deepEqual(
    imgs.map(i => i.localPath || i.src),
    [
      '/home/user/uploads/0-input.png',
      '/home/user/out/1-hero.jpg',
      '/home/user/out/2-preview.webp',
      '/home/user/proj/figs/3-diagram.svg',
      '/home/user/out/4-code.gif',
      '/home/user/out/5-bare.png',
      'https://example.com/6-remote.jpeg?w=800',
      'https://cdn.example.com/7-cdn.avif',
    ],
  )
  assert.equal(imgs[0].caption, 'Attached')
  assert.equal(imgs[1].label, 'Hero')
  assert.equal(imgs[2].label, 'Preview')
  assert.equal(imgs[3].label, 'Diagram')
})

test('extractImagesFromText deduplicates repeated paths and blocks dangerous schemes', () => {
  const md = [
    'See [a.png](/home/user/a.png), `/home/user/a.png`, and /home/user/a.png.',
    'Bad: ![xss](javascript:alert(1).png) and [bad](javascript:alert(1)/x.jpg) and [mail](mailto:test@a.png).',
  ].join('\n')
  const imgs = extractImagesFromText(md)
  assert.equal(imgs.length, 1)
  assert.equal(imgs[0].localPath, '/home/user/a.png')
  assert.equal(resolveImageItem('javascript:alert(1).png'), null)
  assert.equal(resolveImageItem('mailto:user@example.png'), null)
})

test('extractImagesFromToolBlocks surfaces Read images, base64 tool_results, and image-generator outputs without duplication', () => {
  const results = new Map<string, any>([
    ['t-read-claude', {
      type: 'tool_result',
      tool_use_id: 't-read-claude',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }],
    }],
    ['t-read-agy', {
      type: 'tool_result',
      tool_use_id: 't-read-agy',
      content: 'Image loaded',
    }],
    ['t-gen', {
      type: 'tool_result',
      tool_use_id: 't-gen',
      content: 'Saved generated images to:\n- /home/user/proj/gen1.png\n- /home/user/proj/gen2.webp',
    }],
    ['t-mcp', {
      type: 'tool_result',
      tool_use_id: 't-mcp',
      content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,BBBB' }],
    }],
    ['t-bash', {
      type: 'tool_result',
      tool_use_id: 't-bash',
      content: '/home/user/proj/not-surfaced-from-bash.png',
    }],
  ])

  const blocks = [
    { type: 'tool_use', id: 't-read-claude', name: 'Read', input: { file_path: '/home/user/proj/read1.png' } },
    { type: 'tool_use', id: 't-read-agy', name: 'default_api:read_file', input: { Path: '/home/user/proj/read2.jpg' } },
    { type: 'tool_use', id: 't-gen', name: 'default_api:invoke_subagent', input: { TypeName: 'image-generator', Role: 'Image Generator' } },
    { type: 'tool_use', id: 't-mcp', name: 'mcp__browser__take_screenshot', input: {} },
    { type: 'tool_use', id: 't-bash', name: 'Bash', input: { command: 'ls *.png' } },
  ]

  const imgs = extractImagesFromToolBlocks(blocks, results, '/home/user/proj')
  assert.equal(imgs.length, 5, 'Claude Read + fallback must not duplicate; Bash stdout must not spam')
  assert.equal(imgs[0].localPath, '/home/user/proj/read1.png')
  assert.equal(imgs[0].fallbackSrc, 'data:image/png;base64,AAAA')
  assert.equal(imgs[0].caption, 'Read')
  assert.equal(imgs[1].localPath, '/home/user/proj/read2.jpg')
  assert.equal(imgs[2].localPath, '/home/user/proj/gen1.png')
  assert.equal(imgs[2].caption, 'Generated')
  assert.equal(imgs[3].localPath, '/home/user/proj/gen2.webp')
  assert.equal(imgs[4].src, 'data:image/jpeg;base64,BBBB')

  // Adjacent activity/reply dedup keeps unique Read images while hiding duplicates already in the reply
  const replyImgs = extractImagesFromText('Here is [gen1.png](/home/user/proj/gen1.png) and [read1.png](/home/user/proj/read1.png)')
  const remaining = excludeImagesByKey(imgs, replyImgs)
  assert.deepEqual(
    remaining.map(i => i.localPath || i.src),
    ['/home/user/proj/read2.jpg', '/home/user/proj/gen2.webp', 'data:image/jpeg;base64,BBBB'],
  )
})

test('toolOutputDisplay handles Anthropic, OMP, Codex, and agy image_file result blocks', () => {
  const out = toolOutputDisplay({
    content: [
      { type: 'text', text: 'ok' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'P1' } },
      { type: 'image', mimeType: 'image/webp', data: 'P2' },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,P3' },
    ],
  })
  assert.equal(out.text, 'ok')
  assert.deepEqual(out.images, [
    { mediaType: 'image/png', data: 'P1' },
    { mediaType: 'image/webp', data: 'P2' },
    { mediaType: 'image/jpeg', data: 'P3' },
  ])
  assert.equal(dedupeImages([{ src: 'a', label: 'a' }, { src: 'a', label: 'a' }]).length, 1)

  const agyOut = toolOutputDisplay({
    details: { displayContent: { text: 'summary' } },
    content: [
      { type: 'text', text: 'raw' },
      { type: 'image_file', mimeType: 'image/jpeg', path: '/tmp/media_1.jpg' },
    ],
  })
  assert.equal(agyOut.text, 'summary')
  assert.deepEqual(agyOut.images, [{ mediaType: 'image/jpeg', path: '/tmp/media_1.jpg' }])

  const results = new Map<string, any>([
    ['agy-500', {
      type: 'tool_result',
      tool_use_id: 'agy-500',
      content: [
        { type: 'text', text: 'Showing binary file of type image/png (MediaResolution=high)' },
        { type: 'image_file', mimeType: 'image/jpeg', path: '/tmp/.tempmediaStorage/media_500.jpg' },
      ],
    }],
  ])
  const imgs = extractImagesFromToolBlocks(
    [{ type: 'tool_use', id: 'agy-500', name: 'read_file', input: { Path: '/tmp/deleted_render.png' } }],
    results,
  )
  assert.equal(imgs.length, 1)
  assert.equal(imgs[0].localPath, '/tmp/deleted_render.png')
  assert.equal(imgs[0].fallbackSrc, '/api/file?path=%2Ftmp%2F.tempmediaStorage%2Fmedia_500.jpg')
})
