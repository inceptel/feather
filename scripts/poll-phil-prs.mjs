#!/usr/bin/env node
// Polls open GitHub PRs on inceptel/feather authored strictly by philipmaymin (targeting v3).
// Only updates pending file when there is an untriaged PR or new head commit SHA,
// so the downstream LLM triage rule runs with zero wasted tokens when nothing changed.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const REPO = process.env.FEATHER_PR_REPO || 'inceptel/feather'
const AUTHOR = (process.env.FEATHER_PR_AUTHOR || 'philipmaymin').toLowerCase()
const BASE = process.env.FEATHER_PR_BASE || 'v3'
const STATE_DIR = process.env.FEATHER_STATE_DIR || '/home/user/.feather/v3-state'
const TRIAGE_FILE = path.join(STATE_DIR, 'phil-pr-triage.json')
const PENDING_FILE = path.join(STATE_DIR, 'phil-pr-pending.json')

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

const raw = execFileSync('gh', [
  'pr', 'list',
  '--repo', REPO,
  '--state', 'open',
  '--base', BASE,
  '--author', AUTHOR,
  '--limit', '30',
  '--json', 'number,title,url,headRefName,headRefOid,baseRefName,updatedAt,author',
], { encoding: 'utf8', timeout: 20_000 })

const allPrs = JSON.parse(raw)
// Defense-in-depth: strictly verify author login & base branch in code as well.
const philPrs = allPrs.filter(pr =>
  String(pr?.author?.login || '').toLowerCase() === AUTHOR &&
  String(pr?.baseRefName || '') === BASE
)

const ledger = readJson(TRIAGE_FILE, { seen: {} })
const seen = ledger && typeof ledger.seen === 'object' ? ledger.seen : {}

const untriaged = philPrs.filter(pr => seen[String(pr.number)] !== pr.headRefOid)
if (!untriaged.length) {
  console.log(`no untriaged ${AUTHOR} PRs on ${REPO} (${BASE}); ${philPrs.length} open`)
  process.exit(0)
}

const existingPending = readJson(PENDING_FILE, null)
const prevKey = JSON.stringify((existingPending?.prs || []).map(p => `${p.number}:${p.headRefOid}`).sort())
const nextKey = JSON.stringify(untriaged.map(p => `${p.number}:${p.headRefOid}`).sort())

if (prevKey === nextKey) {
  console.log(`pending unchanged (${untriaged.map(p => `#${p.number}`).join(', ')})`)
  process.exit(0)
}

fs.mkdirSync(STATE_DIR, { recursive: true })
const payload = {
  repo: REPO,
  author: AUTHOR,
  base: BASE,
  checkedAt: new Date().toISOString(),
  prs: untriaged.map(p => ({
    number: p.number,
    title: p.title,
    url: p.url,
    headRefName: p.headRefName,
    headRefOid: p.headRefOid,
    updatedAt: p.updatedAt,
  })),
}
const tmp = `${PENDING_FILE}.tmp-${process.pid}`
fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
fs.renameSync(tmp, PENDING_FILE)
console.log(`queued ${untriaged.length} untriaged ${AUTHOR} PR(s): ${untriaged.map(p => `#${p.number}`).join(', ')}`)
