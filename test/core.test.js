import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createJsonState, isRecord } from '../server/state.js'
import { createLlmClient } from '../server/core/llm.js'
import { loadConfig } from '../server/config.js'
import { createLinksService } from '../server/core/links.js'
import { createAutopilot, parseAutopilotBoundary } from '../server/core/autopilot.js'
import { createInboxService } from '../server/core/inbox.js'
import { createFeatherServer } from '../server/index.js'

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'feather3-test-'))
}

test('Inbox summaries discover local OMP only, with explicit gateways taking precedence', t => {
  const home = tmpDir()
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const gateways = overrides => loadConfig({ HOME: home, ...overrides }).llmGateways
  assert.deepEqual(gateways(), [])
  fs.mkdirSync(path.join(home, '.omp'))
  fs.writeFileSync(path.join(home, '.omp', 'auth-gateway.token'), '', { mode: 0o600 })
  assert.deepEqual(gateways().map(g => g.name), ['omp-gateway'])
  assert.deepEqual(gateways({ FEATHER_LLM_GATEWAYS: '[]' }), [])
  const custom = [{ name: 'custom', url: 'https://example.org/v1/chat/completions', model: 'summary' }]
  assert.deepEqual(gateways({ FEATHER_LLM_GATEWAYS: JSON.stringify(custom) }), custom)
})

test('llm client falls back across pluggable OpenAI-compatible gateways', async () => {
  const called = []
  const fetchImpl = async (url) => {
    called.push(url)
    if (url.includes('gw1')) return { ok: false, status: 503, text: async () => 'down' }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ needsYou: true, headline: 'Pick deploy port', summary: 'Build passed. Ready to deploy on 4875.', question: 'Approve port 4875?' }) } }],
      }),
    }
  }
  const llm = createLlmClient({
    gateways: [
      { name: 'primary', url: 'http://gw1/v1/chat/completions', token: 't1', model: 'm1' },
      { name: 'backup', url: 'http://gw2/v1/chat/completions', token: 't2', model: 'm2' },
    ],
    fetchImpl,
  })
  const out = await llm.summarizeForInbox({ title: 'Build', text: 'Build passed, should I deploy on 4875?' })
  assert.deepEqual(called, ['http://gw1/v1/chat/completions', 'http://gw2/v1/chat/completions'])
  assert.equal(out.gateway, 'backup')
  assert.equal(out.needsYou, true)
  assert.equal(out.headline, 'Pick deploy port')
})

test('links service auto-detects FRONT.md in chat workspace folder', () => {
  const dir = tmpDir()
  const chatDir = path.join(dir, 'chat-a')
  fs.mkdirSync(chatDir, { recursive: true })
  const frontFile = path.join(chatDir, 'FRONT.md')
  fs.writeFileSync(frontFile, '# Status\nAll green.')

  const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
  chatsState.write({ c1: { cwd: chatDir, title: 'Demo' } })
  const links = createLinksService({ chatsState, home: dir })

  const list = links.list('c1')
  assert.equal(list.length, 1)
  assert.equal(list[0].front, true)
  assert.equal(list[0].auto, true)
  assert.equal(list[0].target, frontFile)
  assert.equal(links.hasFrontPage(chatsState.read().c1), true)

  links.clearFront('c1')
  assert.equal(links.list('c1').length, 0)
  links.closeAll()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('autopilot single generation cancels stale continuation and detects BLOCKED/DONE', async () => {
  const dir = tmpDir()
  const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
  chatsState.write({ c1: { title: 'Test' } })
  const sent = []
  const ap = createAutopilot({ chatsState, sendToChat: async (id, text) => { sent.push({ id, text }); return { ok: true } }, delayMs: 25 })

  assert.equal(parseAutopilotBoundary('Need key.\nBLOCKED: Provide API token').blocked, 'Provide API token')
  assert.equal(parseAutopilotBoundary('All tests pass.\nDONE: Shipped v3').done, 'Shipped v3')

  ap.start('c1', { objective: 'Build' })
  ap.onTurnEnd('c1', 'Step 1 finished.')
  ap.stop('c1') // Immediately bumps generation; queued timer must not send!
  await new Promise(r => setTimeout(r, 60))
  assert.equal(sent.length, 0)
  assert.equal(ap.getState('c1').status, 'stopped')

  ap.start('c1', { objective: 'Build' })
  ap.onTurnEnd('c1', 'Finished!\nDONE: Complete')
  assert.equal(ap.getState('c1').enabled, false)
  assert.equal(ap.getState('c1').status, 'done')
  ap.closeAll()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('inbox service records turnEnd and sends direct reply into owning chat', async () => {
  const dir = tmpDir()
  const chatsState = createJsonState({ file: path.join(dir, 'chats.json'), defaultValue: {}, validate: isRecord })
  chatsState.write({ c1: { agent: 'agy', title: 'Boat' } })
  const llm = createLlmClient({ gateways: [] }) // uses clean fallback
  const delivered = []
  const inbox = createInboxService({
    file: path.join(dir, 'inbox.json'),
    llm,
    chatsState,
    sendToChat: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    createChat: async () => ({ id: 'new-1' }),
  })

  const card = await inbox.recordTurnEnd('c1', 'Ready to order the Honda kit?')
  assert.equal(card.kind, 'needs_you')
  assert.equal(inbox.unreadCount(), 1)

  const res = await inbox.reply(card.id, 'Yes order it')
  assert.equal(res.sessionId, 'c1')
  assert.deepEqual(delivered, [{ id: 'c1', text: 'Yes order it' }])
  assert.equal(inbox.unreadCount(), 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('HTTP server boots cleanly and serves health, quick-links, wiki, and inbox', async () => {
  const dir = tmpDir()
  const wikiDir = path.join(dir, 'wiki')
  fs.mkdirSync(wikiDir, { recursive: true })
  fs.writeFileSync(path.join(wikiDir, 'Home.md'), '# Shared Wiki\nHello world.')

  const instance = createFeatherServer({
    PORT: '0',
    HOME: dir,
    FEATHER_STATE_DIR: path.join(dir, 'state'),
    FEATHER_PROJECTS_DIR: path.join(dir, 'projects'),
    FEATHER_WIKI_DIR: wikiDir,
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const port = instance.server.address().port
  const base = `http://127.0.0.1:${port}`
  try {
    const health = await fetch(`${base}/api/health`).then(r => r.json())
    assert.equal(health.status, 'ok')
    assert.equal(health.version, '3.0.0')

    await fetch(`${base}/api/quick-links`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ label: 'Voice', url: '/voice/' }]),
    })
    const ql = await fetch(`${base}/api/quick-links`).then(r => r.json())
    assert.deepEqual(ql, [{ label: 'Voice', url: '/voice/' }])

    const wikiList = await fetch(`${base}/api/wiki`).then(r => r.json())
    assert.equal(wikiList.pages.length, 1)
    assert.equal(wikiList.pages[0].page, 'Home.md')

    const wikiSearch = await fetch(`${base}/api/wiki/search?q=world`).then(r => r.json())
    assert.equal(wikiSearch.results.length, 1)
  } finally {
    instance.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
