import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

const MAX_PREFS_CHARS = 3200
const PREFS_FILENAME = 'PREFS.md'

export const DEFAULT_PREFS_TEMPLATE = `# Personal Preferences & Routing Rules

This file is human-edited and injected into every new Feather chat and intake router (never overwritten by auto-memory).

## Link & Capture Routing
- Articles, X posts, and long YouTube videos → summarize in 3–5 crisp bullets and save to **Read**.
- Products, Amazon/eBay/Home Depot links, or gear finds → extract price + key pros/cons and save to **Buy**.
- Movies, TV shows, podcasts, or books → save to **Watch** with a one-line hook.
- If a capture includes a specific instruction or question → spawn a chat and put the result in **Inbox**.

## Email & Newsletter Triage
- **Needs Action:** real people waiting on a reply, unpaid invoices/bills, school/family/medical items, calendar changes, expiring approvals.
- **Silent / Ignore:** Uber Eats / DoorDash / Amazon order receipts, automated shipping updates, promotional sales, marketing blasts.
- **Newsletters:** skip promos; synthesize substantive tech/AI/finance newsletters into one short daily **Read** brief.

## Reading & Communication Style
- Concise, direct, outcome-first. Lead with the verdict, then supporting bullets.
- For casual outbound texts: lowercase, brief, natural.
- Don't over-explain background I already know; call out what is unverified.

## Shopping & Discovery
- Functional staples → quick Amazon check.
- Gear / aesthetic / high-consideration buys → surface 2–3 genuinely strong options with tradeoffs, not generic SEO listicles.
`

export function createPrefsService({ wikiDir, maxChars = MAX_PREFS_CHARS }) {
  const filePath = path.join(path.resolve(wikiDir), PREFS_FILENAME)

  function readRaw() {
    try { return fs.readFileSync(filePath, 'utf8') }
    catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[prefs] read failed: ${e.message}`)
      return ''
    }
  }

  function readForPrompt() {
    const raw = readRaw().trim()
    if (!raw) return ''
    return raw.length > maxChars ? `${raw.slice(0, maxChars - 1)}…` : raw
  }

  function write(content) {
    if (typeof content !== 'string') throw httpError(400, 'content must be a string')
    if (content.length > 32_000) throw httpError(400, 'PREFS.md exceeds 32 KB limit')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, filePath)
    return { path: filePath, bytes: Buffer.byteLength(content, 'utf8') }
  }

  function ensureDefault() {
    if (fs.existsSync(filePath)) return false
    write(DEFAULT_PREFS_TEMPLATE)
    return true
  }

  return { filePath, readRaw, readForPrompt, write, ensureDefault }
}
