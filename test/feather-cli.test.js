import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureCliLinks } from '../server/core/cli-install.js'
import { buildSystemPrompt } from '../server/prompts.js'
import { runFeatherCli } from '../bin/feather-cli'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeCollector() {
  let buf = ''
  return { write: (s) => { buf += s }, text: () => buf }
}

test('ensureCliLinks installs symlinks idempotently, replaces stale symlinks, and skips regular files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-cli-inst-'))
  try {
    const binDir = path.join(tmp, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    // Stale symlink for sidecar should be replaced
    fs.symlinkSync('/nonexistent/old-v2/bin/sidecar', path.join(binDir, 'sidecar'))
    // Unrelated regular file for feather-search must NOT be clobbered
    fs.writeFileSync(path.join(binDir, 'feather-search'), '#!/bin/sh\necho custom\n')

    const first = ensureCliLinks({ appDir, binDir })
    const byName = Object.fromEntries(first.map(r => [r.name, r]))
    assert.equal(byName['feather-cli'].status, 'linked')
    assert.equal(byName['sidecar'].status, 'linked')
    assert.equal(byName['feather-instance'].status, 'linked')
    assert.equal(byName['feather-search'].status, 'skipped-non-symlink')
    assert.equal(fs.readlinkSync(path.join(binDir, 'feather-cli')), path.join(appDir, 'bin', 'feather-cli'))
    assert.equal(fs.readlinkSync(path.join(binDir, 'sidecar')), path.join(appDir, 'bin', 'sidecar'))

    const second = ensureCliLinks({ appDir, binDir })
    assert.equal(second.find(r => r.name === 'feather-cli').status, 'ok')
    assert.equal(second.find(r => r.name === 'sidecar').status, 'ok')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('runFeatherCli dispatches rename, link, search, chats, and sidecar commands with bridge env', async () => {
  const calls = []
  const sid = '11111111-1111-4111-8111-111111111111'
  const mockFetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : null })
    if (url.endsWith('/rename')) return new Response(JSON.stringify({ ok: true, title: 'My Clean Title' }), { status: 200 })
    if (url.endsWith('/links')) return new Response(JSON.stringify({ ok: true }), { status: 200 })
    if (url.includes('/api/wiki/search')) return new Response(JSON.stringify({ results: [{ page: 'Home.md', title: 'Home', snippet: [{ text: 'wiki hit' }] }] }), { status: 200 })
    if (url.includes('/api/sessions?q=')) return new Response(JSON.stringify({ sessions: [{ id: sid, agent: 'agy', title: 'Test Chat', match: { snippet: [{ text: 'chat hit' }] } }] }), { status: 200 })
    if (url.endsWith('/api/sidecar/post')) return new Response(JSON.stringify({ ok: true, seq: 3, group: 'grp-1' }), { status: 200 })
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  const env = { FEATHER_URL: 'http://127.0.0.1:4875', FEATHER_SESSION_ID: sid, FEATHER_BRIDGE_TOKEN: 'tok-abc' }

  const out1 = makeCollector(), err1 = makeCollector()
  assert.equal(await runFeatherCli(['rename', 'My Clean Title'], { env, fetchImpl: mockFetch, stdout: out1, stderr: err1 }), 0)
  assert.match(out1.text(), /My Clean Title/)
  assert.equal(calls[0].url, `http://127.0.0.1:4875/api/sessions/${sid}/rename`)

  const out2 = makeCollector(), err2 = makeCollector()
  assert.equal(await runFeatherCli(['link', 'Preview', '/tmp/a.png', '--front'], { env, fetchImpl: mockFetch, stdout: out2, stderr: err2 }), 0)
  assert.equal(calls[1].headers['X-Feather-Bridge-Token'], 'tok-abc')
  assert.deepEqual(calls[1].body, { action: 'add', label: 'Preview', target: '/tmp/a.png', front: true })

  const out3 = makeCollector(), err3 = makeCollector()
  assert.equal(await runFeatherCli(['search', 'boat'], { env, fetchImpl: mockFetch, stdout: out3, stderr: err3 }), 0)
  assert.match(out3.text(), /=== WIKI ===/)
  assert.match(out3.text(), /=== CHATS ===/)

  const out4 = makeCollector(), err4 = makeCollector()
  assert.equal(await runFeatherCli(['sidecar', 'post', '--to', 'astra', 'check rev d'], { env, fetchImpl: mockFetch, stdout: out4, stderr: err4 }), 0)
  assert.deepEqual(calls[calls.length - 1].body, { fromPrefix: '11111111', to: 'astra', text: 'check rev d' })
})

test('buildSystemPrompt uses feather-cli instead of raw curl and adds concise agy delta', () => {
  const agyPrompt = buildSystemPrompt({
    id: '11111111-1111-4111-8111-111111111111',
    cwd: '/home/user/projects/demo',
    agent: 'agy',
    wikiDir: '/home/user/wiki',
  })
  assert.ok(agyPrompt.includes('feather-cli rename'))
  assert.ok(agyPrompt.includes('feather-cli link'))
  assert.ok(agyPrompt.includes('feather-cli search'))
  assert.equal(agyPrompt.includes('curl -sS'), false, 'should not inject raw curl boilerplate')
  assert.ok(agyPrompt.includes('Antigravity desktop app'))

  const claudePrompt = buildSystemPrompt({
    id: '11111111-1111-4111-8111-111111111111',
    cwd: '/home/user/projects/demo',
    agent: 'claude',
    wikiDir: '/home/user/wiki',
  })
  assert.equal(claudePrompt.includes('Antigravity desktop app'), false)
})
