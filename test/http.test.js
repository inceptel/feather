import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFeatherServer } from '../server/index.js'

test('HTTP integration: Express 5 routes, static SPA, page proxy, uploads, wiki, inbox, quick-links, scheduler', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-v3-http-'))
  const stateDir = path.join(root, '.feather-state')
  const wikiDir = path.join(root, 'wiki')
  const projectsDir = path.join(root, 'projects')
  fs.mkdirSync(projectsDir, { recursive: true })
  const pageFile = path.join(projectsDir, 'demo', 'front.html')
  fs.mkdirSync(path.dirname(pageFile), { recursive: true })
  fs.writeFileSync(pageFile, '<!doctype html><h1>Hello Front Page</h1>')

  const instance = createFeatherServer({
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '0',
    HOME: root,
    FEATHER_STATE_DIR: stateDir,
    FEATHER_WIKI_DIR: wikiDir,
    FEATHER_PROJECTS_DIR: projectsDir,
    FEATHER_REAP_OWNED_ONLY: '1',
  })

  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const { port } = instance.server.address()
  const base = `http://127.0.0.1:${port}`

  try {
    // Health
    const health = await fetch(`${base}/api/health`).then(r => r.json())
    assert.equal(health.status, 'ok')
    assert.equal(health.version, '3.0.0')
    assert.ok(Array.isArray(health.gateways))

    // Agents
    const agents = await fetch(`${base}/api/agents`).then(r => r.json())
    assert.equal(agents.agents.length, 4)

    // Quick Links (Proxy Links)
    const setLinks = await fetch(`${base}/api/quick-links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ label: 'Feather v3', url: '/v3/' }, { label: 'Help', url: '/help/' }]),
    })
    assert.equal(setLinks.status, 200)
    const gotLinks = await fetch(`${base}/api/quick-links`).then(r => r.json())
    assert.equal(gotLinks.length, 2)
    assert.equal(gotLinks[0].url, '/v3/')

    // Live HTML page wildcard route (/api/page/{*filepath})
    const pageRes = await fetch(`${base}/api/page/${pageFile.replace(/^\//, '')}`)
    assert.equal(pageRes.status, 200)
    assert.match(await pageRes.text(), /Hello Front Page/)

    // Files listing & file read
    const filesRes = await fetch(`${base}/api/files?dir=${encodeURIComponent(projectsDir)}`).then(r => r.json())
    assert.ok(filesRes.entries.some(e => e.name === 'demo'))
    const fileRes = await fetch(`${base}/api/file?path=${encodeURIComponent(pageFile)}`)
    assert.equal(fileRes.status, 200)

    const missing = path.join(projectsDir, 'demo', 'missing.mp4')
    for (const url of ['/api/page' + missing, '/api/file?path=' + encodeURIComponent(missing)]) {
      const response = await fetch(base + url)
      assert.equal(response.status, 404)
      assert.deepEqual(await response.json(), { error: 'not found' })
    }

    // Idempotent upload
    const up1 = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: { 'X-Filename': 'note.txt', 'X-Upload-Id': 'upload_test_12345' },
      body: 'hello feather',
    }).then(r => r.json())
    assert.equal(up1.ok, true)
    // Uploaded files under dotfile dirs (like ~/.feather/v3-state/uploads) must serve 200 via /api/file
    const fetchedUpload = await fetch(`${base}/api/file?path=${encodeURIComponent(up1.path)}`)
    assert.equal(fetchedUpload.status, 200)
    assert.equal(await fetchedUpload.text(), 'hello feather')
    const up2 = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: { 'X-Filename': 'note.txt', 'X-Upload-Id': 'upload_test_12345' },
      body: 'hello feather',
    }).then(r => r.json())
    assert.equal(up2.path, up1.path)
    const conflict = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: { 'X-Filename': 'note.txt', 'X-Upload-Id': 'upload_test_12345' },
      body: 'different payload',
    })
    assert.equal(conflict.status, 409)

    // Large streaming upload (> 50 MB) must succeed without HTTP 413
    const oneMb = Buffer.alloc(1024 * 1024, 0x61)
    let remaining = 55
    const bigStream = new ReadableStream({
      pull(controller) {
        if (remaining-- > 0) controller.enqueue(oneMb)
        else controller.close()
      },
    })
    const bigRes = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: { 'X-Filename': 'clip.mov', 'X-Upload-Id': 'upload_large_movie_1' },
      body: bigStream,
      duplex: 'half',
    })
    assert.equal(bigRes.status, 200)
    const bigJson = await bigRes.json()
    assert.equal(fs.statSync(bigJson.path).size, 55 * 1024 * 1024)

    // Wiki write, read, list, search
    await fetch(`${base}/api/wiki/page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 'Home.md', content: '# Home\nFeather v3 rocks.' }),
    })
    const wikiPage = await fetch(`${base}/api/wiki/page?page=Home.md`).then(r => r.json())
    assert.match(wikiPage.content, /Feather v3 rocks/)

    assert.equal((await fetch(`${base}/api/memory`)).status, 404)
    assert.equal((await fetch(`${base}/api/memory/consolidate`, { method: 'POST' })).status, 404)

    // Unified Inbox digest + mark
    const digest = await fetch(`${base}/api/inbox/digest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Build green', summary: 'All checks passed.', kind: 'digest' }),
    }).then(r => r.json())
    assert.equal(digest.headline, 'Build green')
    const inbox = await fetch(`${base}/api/inbox`).then(r => r.json())
    assert.equal(inbox.unread, 1)
    await fetch(`${base}/api/inbox/${digest.id}/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unread: false }),
    })
    const inboxAfter = await fetch(`${base}/api/inbox`).then(r => r.json())
    assert.equal(inboxAfter.unread, 0)

    // Scheduler command rule run + delete
    const upsertRes = await fetch(`${base}/api/scheduler/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'echo-job', kind: 'command', cwd: root, every: '1h', enabled: false, command: '/bin/echo', args: ['hi-v3'] }),
    })
    assert.equal(upsertRes.status, 200)
    const run = await fetch(`${base}/api/scheduler/rules/echo-job/run`, { method: 'POST' }).then(r => r.json())
    assert.equal(run.ok, true)
    assert.ok(run.runId)
    await fetch(`${base}/api/scheduler/rules/echo-job`, { method: 'DELETE' })

    // Static built SPA index + fallback route
    const rootHtml = await fetch(`${base}/`).then(r => r.text())
    assert.match(rootHtml, /<div id="root"><div class="launch" role="status">/)
    assert.doesNotMatch(rootHtml, /feather-previous-mount/)
    const manifest = await fetch(base + '/manifest.json').then(r => r.json())
    assert.equal(manifest.display,'standalone')
    assert.equal(manifest.start_url,'./')
    assert.equal(manifest.name,'Feather')
    assert.match((await fetch(base + '/sw.js')).headers.get('cache-control'), /no-store/)
    assert.equal((await fetch(base + '/mobile/missing.png')).status,404)
    const spaHtml = await fetch(`${base}/some/client/view`).then(r => r.text())
    assert.equal(spaHtml, rootHtml)
  } finally {
    instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
