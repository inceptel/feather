import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createFeatherServer } from '../server/index.js'

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

test('HTTP parity: CSP sandbox on /api/file, /api/page/dir 301, 404 on missing /assets & /api, strict pins, live search, SSE replay', async () => {
  const root = mkTmp('feather-http-parity-')
  const stateDir = path.join(root, 'state')
  const projectsDir = path.join(root, 'projects')
  const claudeDir = path.join(root, '.claude', 'projects', 'demo')
  fs.mkdirSync(path.join(projectsDir, 'site'), { recursive: true })
  fs.mkdirSync(claudeDir, { recursive: true })
  const htmlFile = path.join(projectsDir, 'site', 'index.html')
  fs.writeFileSync(htmlFile, '<!doctype html><script>alert(1)</script><h1>Site</h1>')
  const delFile = path.join(projectsDir, 'temp.txt')
  fs.writeFileSync(delFile, 'delete me')

  const instance = createFeatherServer({
    ...process.env, HOST: '127.0.0.1', PORT: '0', HOME: root,
    FEATHER_STATE_DIR: stateDir, FEATHER_WIKI_DIR: path.join(root, 'wiki'),
    FEATHER_PROJECTS_DIR: projectsDir, FEATHER_REAP_OWNED_ONLY: '1',
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const { port } = instance.server.address()
  const base = `http://127.0.0.1:${port}`

  try {
    // Health includes capabilities for bin/feather-instance
    const health = await fetch(`${base}/api/health`).then(r => r.json())
    assert.equal(health.status, 'ok')
    assert.equal(typeof health.capabilities?.readOnly, 'boolean')

    // GET /api/file serves HTML with CSP sandbox + supports ?download=1
    const rawHtml = await fetch(`${base}/api/file?path=${encodeURIComponent(htmlFile)}`)
    assert.equal(rawHtml.status, 200)
    assert.equal(rawHtml.headers.get('content-security-policy'), 'sandbox;')
    const dl = await fetch(`${base}/api/file?path=${encodeURIComponent(htmlFile)}&download=1`)
    assert.match(dl.headers.get('content-disposition') || '', /attachment/)

    // GET /api/page/dir redirects 301 to /api/page/dir/ so relative assets resolve
    const dirNoSlash = await fetch(`${base}/api/page/${path.join(projectsDir, 'site').replace(/^\//, '')}`, { redirect: 'manual' })
    assert.equal(dirNoSlash.status, 301)
    assert.match(dirNoSlash.headers.get('location') || '', /\/site\/$/)

    // DELETE /api/file deletes workspace file and refuses HOME
    const delOk = await fetch(`${base}/api/file?path=${encodeURIComponent(delFile)}`, { method: 'DELETE' })
    assert.equal(delOk.status, 200)
    assert.equal(fs.existsSync(delFile), false)
    const delHome = await fetch(`${base}/api/file?path=${encodeURIComponent(root)}`, { method: 'DELETE' })
    assert.equal(delHome.status, 403)

    // Missing /assets/* and /api/* return 404 (NOT 200 index.html!)
    const missingAsset = await fetch(`${base}/assets/nonexistent-hash.js`)
    assert.equal(missingAsset.status, 404)
    const missingApi = await fetch(`${base}/api/does-not-exist`)
    assert.equal(missingApi.status, 404)

    // Strict pin validation
    const badPin1 = await fetch(`${base}/api/chat-pins/..%2Fescape`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true }),
    })
    assert.equal(badPin1.status, 400)
    const badPin2 = await fetch(`${base}/api/chat-pins/valid-id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: 'yes' }),
    })
    assert.equal(badPin2.status, 400)

    // Post-boot live search finds newly written transcript immediately
    const sid = '55555555-5555-4555-8555-555555555555'
    const tf = path.join(claudeDir, `${sid}.jsonl`)
    fs.writeFileSync(tf, JSON.stringify({
      type: 'user', uuid: 'u1', timestamp: '2026-11-29T12:00:00Z', cwd: projectsDir,
      message: { role: 'user', content: 'unique_hyperdrive_needle' },
    }) + '\n')
    const found = await fetch(`${base}/api/sessions?q=unique_hyperdrive_needle`).then(r => r.json())
    assert.ok(found.sessions.some(s => s.id === sid))

    // Messages snapshot includes working flag and cursor
    const msgSnap = await fetch(`${base}/api/sessions/${sid}/messages`).then(r => r.json())
    assert.equal(msgSnap.working, true)
    assert.ok(msgSnap.cursor > 0)

    // SSE replay: explicit lastEventId=0 replays from start, and Last-Event-ID header beats stale query param
    async function readSseHead(url, headers = {}) {
      const ac = new AbortController()
      const res = await fetch(url, { headers, signal: ac.signal })
      const reader = res.body.getReader()
      let out = ''
      const timer = setTimeout(() => ac.abort(), 400)
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          out += new TextDecoder().decode(value)
          if (out.includes('unique_hyperdrive_needle') || out.includes('event: connected')) {
            if (out.includes('event: message')) break
          }
        }
      } catch {}
      finally { clearTimeout(timer); ac.abort(); try { await reader.cancel() } catch {} }
      return out
    }
    const text0 = await readSseHead(`${base}/api/sessions/${sid}/stream?lastEventId=0`)
    assert.match(text0, /unique_hyperdrive_needle/)

    const textHdr = await readSseHead(`${base}/api/sessions/${sid}/stream?lastEventId=0`, { 'Last-Event-ID': String(msgSnap.cursor) })
    assert.match(textHdr, /event: connected/)
    assert.ok(!textHdr.includes('unique_hyperdrive_needle'))

    // bin/feather-instance normalizes authoritative FEATHER_URL cleanly
    const resolved = execFileSync(path.resolve('bin/feather-instance'), [], {
      env: { ...process.env, FEATHER_URL: `${base}/` },
      encoding: 'utf8',
    }).trim()
    assert.equal(resolved, base)
  } finally {
    instance.server.closeAllConnections?.()
    instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('health advertises transcription exactly when the server accepts audio', async () => {
  for (const [options, status] of [
    [{}, 503],
    [{ FEATHER_OPENAI_API_KEY:'fixture' }, 400],
    [{ FEATHER_DEEPGRAM_API_KEY:'fixture' }, 400],
    [{ FEATHER_OPENAI_API_KEY:'fixture', FEATHER_READ_ONLY:'1' }, 403],
  ]) {
    const root = mkTmp('feather-speech-')
    const instance = createFeatherServer({ HOME:root, FEATHER_STATE_DIR:path.join(root,'state'), ...options })
    try {
      await new Promise(resolve => instance.server.listen(0,'127.0.0.1',resolve))
      const base = 'http://127.0.0.1:' + instance.server.address().port
      const health = await fetch(base + '/api/health').then(r => r.json())
      assert.equal(health.capabilities.transcription, status === 400)
      assert.ok(!JSON.stringify(health).includes('fixture'))
      // An empty request checks setup without ever calling a provider.
      assert.equal((await fetch(base + '/api/transcribe', {method:'POST'})).status, status)
    } finally {
      instance.close()
      fs.rmSync(root,{recursive:true,force:true})
    }
  }
})

test('FEATHER_READ_ONLY=1 allows GETs and blocks all API mutations with 403', async () => {
  const root = mkTmp('feather-ro-parity-')
  const instance = createFeatherServer({
    ...process.env, HOST: '127.0.0.1', PORT: '0', HOME: root,
    FEATHER_STATE_DIR: path.join(root, 'state'), FEATHER_READ_ONLY: '1',
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const { port } = instance.server.address()
  const base = `http://127.0.0.1:${port}`
  try {
    const h = await fetch(`${base}/api/health`).then(r => r.json())
    assert.equal(h.capabilities.readOnly, true)
    const mut = await fetch(`${base}/api/quick-links`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]',
    })
    assert.equal(mut.status, 403)
  } finally {
    instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
