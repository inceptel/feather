import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { splitAgentLabel, agentTitle } from '../frontend/src/lib/agentLabel.ts'
import { plainLabel } from '../frontend/src/lib/plainLabel.ts'
import { AGENT_ART } from '../frontend/src/components/agentArt.ts'

test('an agent label becomes its name and one version number', () => {
  assert.deepEqual(splitAgentLabel('Codex codex-cli 0.177.3'), { name: 'Codex', version: 'v0.177.3' })
  assert.deepEqual(splitAgentLabel('Claude Code 2.1.94 (Claude Code)'), { name: 'Claude Code', version: 'v2.1.94' })
  assert.deepEqual(splitAgentLabel('oh-my-pi omp/18.12.6'), { name: 'oh-my-pi', version: 'v18.12.6' })
  assert.deepEqual(splitAgentLabel('Gemini Neon agy 1.2.3'), { name: 'Gemini Neon', version: 'v1.2.3' })
  assert.equal(agentTitle('Antigravity agy 1.2.3'), 'Antigravity v1.2.3')
  assert.deepEqual(splitAgentLabel('Gemini'), { name: 'Gemini', version: '' })
  assert.equal(agentTitle('Another agent 1.2'), 'Another agent v1.2')
})

test('every supplied agent icon is found by the start of its name', () => {
  assert.deepEqual(AGENT_ART.map(a => a.name), ['Claude Code', 'Codex', 'oh-my-pi', 'Gemini'])
  for (const art of AGENT_ART) {
    assert.match(art.svg, /^<svg[\s\S]*<\/svg>$/)
    for (const [, id] of art.svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(art.svg.includes(`id="${id}"`), art.name + ' ' + id)
  }
})

test('labels from an AI or the server lose their emoji and keep their words', () => {
  assert.equal(plainLabel('📦 Deliveries'), 'Deliveries')
  assert.equal(plainLabel('Family 👨‍👩‍👧 & home'), 'Family & home')
  assert.equal(plainLabel('Route 66'), 'Route 66')
})

test('no emoji or symbol glyph is written into the interface source', () => {
  const root = new URL('../frontend/src', import.meta.url).pathname
  const glyph = /[\p{Emoji_Presentation}\u{1F000}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\uFE0F]/u
  const found: string[] = []
  for (const name of fs.readdirSync(root, { recursive: true }) as string[]) {
    if (!/\.(tsx?|css)$/.test(name) || name.endsWith('lib/plainLabel.ts')) continue
    const text = fs.readFileSync(path.join(root, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ''))
    text.split('\n').forEach((line, i) => { if (glyph.test(line.replace(/(^|\s)\/\/.*$/, ''))) found.push(`${name}:${i + 1} ${line.trim().slice(0, 120)}`) })
  }
  assert.deepEqual(found, [])
})
