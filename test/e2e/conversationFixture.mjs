import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createFeatherServer } from '../../server/index.js'

const playwright = createRequire(import.meta.url)('playwright')

// Exercise the real snapshot and event stream against two temporary transcripts.
// No agent starts. Writes (including sends) must be explicitly handled by the test.
export async function setup(t, engine, desktop = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-chat-'))
  const dir = path.join(root, '.codex', 'sessions')
  const state = path.join(root, 'state')
  for (const folder of [dir, state]) fs.mkdirSync(folder, { recursive: true })
  const meta = {}
  function chat(title) {
    const id = randomUUID()
    const file = path.join(dir, 'rollout-' + id + '.jsonl')
    meta[id] = { agent: 'codex', title, externalId: id, cwd: root, ownedByV3: true }
    const append = payload => fs.appendFileSync(file, JSON.stringify({
      type: 'response_item', timestamp: new Date().toISOString(), payload,
    }) + '\n')
    function say(text, role = 'assistant') {
      append({ type: 'message', role, id: randomUUID(),
        content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] })
    }
    say('Please collect the notes.', 'user')
    return { id, say, append }
  }
  const a = chat('Trail notes')
  const b = chat('Juniper field guide')
  b.say('The new cover is in the print folder.')
  fs.writeFileSync(path.join(state, 'chats.json'), JSON.stringify(meta))

  const instance = createFeatherServer({
    HOME: root, FEATHER_STATE_DIR: state, FEATHER_READ_ONLY: '1', FEATHER_LLM_GATEWAYS: '[]',
  })
  let browser
  t.after(async () => {
    await browser?.close()
    await instance.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + instance.server.address().port
  browser = await playwright[engine].launch()
  // Playwright needs to own the upload routes in tests that mock a send after reload.
  const page = await browser.newPage({ serviceWorkers: 'block', ...(desktop ? {} : {
    isMobile: true, hasTouch: true, viewport: { width: 368, height: 800 },
  }) })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('popup', () => errors.push('Unexpected window'))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === base) {
      if (request.method() === 'GET') return route.continue()
      if (request.method() === 'POST' && /^\/api\/inbox\/session\/[a-f0-9-]+\/clear$/.test(url.pathname))
        return route.fulfill({ json: { ok: true, cleared: 0, ids: [] } })
    }
    errors.push(request.method() + ' ' + url.pathname)
    return route.abort()
  })
  t.after(() => assert.deepEqual(errors, []))
  const open = id => page.goto(base + '/#' + id, { waitUntil: 'domcontentloaded' })
  const button = name => page.getByRole('button', { name, exact: true })
  const compose = page.locator('.composer-input')
  return { page, base, a, b, open, button, compose, helpers: () => openChatSettings(page, desktop) }
}

export async function openChatSettings(page, desktop = false) {
  const button = name => page.getByRole('button', { name, exact:true })
  const chat = page.url()
  if (desktop) await button('Settings').click()
  else {
    await button('Chats').tap()
    await button('More').tap()
  }
  await page.getByRole('switch', {name:/Longer jobs/}).waitFor()
  return async () => {
    if (desktop) await button('Close settings').click()
    else await page.goto(chat, {waitUntil:'domcontentloaded'})
    await page.locator('.composer-input:enabled').waitFor()
  }
}
