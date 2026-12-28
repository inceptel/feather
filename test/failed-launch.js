import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { format } from 'node:util'
import { createFeatherServer } from '../server/index.js'

export const startError = "Couldn't start this chat. Try again."
export const marker = 'private-test-instruction'

export function failingTmux(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-failed-launch-'))
  const original = process.env.PATH
  const logs = []
  for (const level of ['warn', 'error', 'log', 'info']) {
    t.mock.method(console, level, (...args) => logs.push(format(...args)))
  }
  t.after(() => {
    process.env.PATH = original
    fs.rmSync(root, { recursive: true, force: true })
  })
  // Both streams can echo arguments, and an exit code can be a valid HTTP status.
  fs.writeFileSync(path.join(root, 'tmux'), String.raw`#!/bin/sh
case "$1" in
  has-session|list-sessions|kill-session) exit 1 ;;
  load-buffer) /bin/cat "$4" >&2 ;;
  respawn-window) kill -TERM $$ ;;
esac
printf '%s\n' "$@"
printf '%s\n' "$@" >&2
exit 200
`, { mode: 0o700 })
  fs.writeFileSync(path.join(root, 'codex'), '#!/bin/sh\necho ' + marker + ' >&2\nexit 7\n', { mode: 0o700 })
  process.env.PATH = root

  function check(...outputs) {
    // Use a boolean assertion so a regression can't print a credential in CI.
    const all = [...logs, ...outputs].join('\n')
    assert.ok(!all.includes(marker) && !/FEATHER_BRIDGE|bash --rcfile|developer_instructions|Command failed|tmux new-session -/.test(all))
    const dir = path.join(root, 'state', 'tokens')
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) assert.ok(!all.includes(fs.readFileSync(path.join(dir, name), 'utf8')))
    }
  }
  return { root, logs, check }
}

export async function failingServer(t) {
  let instance
  t.after(() => instance?.close())
  const fixture = failingTmux(t)
  const { root } = fixture
  const id = randomUUID()
  const sessions = path.join(root, '.codex', 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  // This transcript was created outside Feather. There is no entry in chats.json.
  const payload = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Plan the trip' }] }
  fs.writeFileSync(path.join(sessions, 'rollout-' + id + '.jsonl'), [
    { type: 'session_meta', payload: { id, cwd: root } },
    { type: 'response_item', timestamp: new Date().toISOString(), payload },
  ].map(item => JSON.stringify(item)).join('\n') + '\n')
  instance = createFeatherServer({
    HOME: root, FEATHER_STATE_DIR: path.join(root, 'state'), FEATHER_DEFAULT_AGENT: 'codex', FEATHER_LLM_GATEWAYS: '[]',
  })
  instance.services.prefs.write(marker)
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve))
  return { ...fixture, base: 'http://127.0.0.1:' + instance.server.address().port, id }
}
