import fs from 'node:fs'
import path from 'node:path'
import { httpError } from '../config.js'

const MAX_NOTE_LEN = 8000
const MAX_ERRORS = 15

export function buildBugTitle({ title = '', note = '', route = '' } = {}) {
  const raw = String(title || '').trim()
  if (raw) {
    const prefixed = /^bug\b/i.test(raw) ? raw : `Bug: ${raw}`
    return prefixed.slice(0, 80)
  }
  const firstLine = String(note || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || ''
  if (firstLine) {
    const clean = firstLine.replace(/\s+/g, ' ').slice(0, 68)
    return (/^bug\b/i.test(clean) ? clean : `Bug: ${clean}`).slice(0, 80)
  }
  const routeLabel = String(route || 'screen').trim().slice(0, 30) || 'screen'
  return `Bug: ${routeLabel} screenshot`
}

export function validateScreenshotPath(rawPath, uploadsDir) {
  if (rawPath == null || rawPath === '') return null
  const str = String(rawPath)
  if (str.includes('\0')) throw httpError(400, 'invalid screenshot path')
  const baseDir = fs.existsSync(uploadsDir) ? fs.realpathSync(uploadsDir) : path.resolve(uploadsDir)
  const resolved = path.resolve(str)
  if (!fs.existsSync(resolved)) throw httpError(400, 'screenshot file not found')
  const realTarget = fs.realpathSync(resolved)
  if (realTarget !== baseDir && !realTarget.startsWith(baseDir + path.sep)) {
    throw httpError(400, 'screenshot path must be inside uploads directory')
  }
  const stat = fs.statSync(realTarget)
  if (!stat.isFile()) throw httpError(400, 'screenshot path is not a file')
  return realTarget
}

export function buildBugPrompt({ note = '', screenshotPath = null, context = {}, filedAt = new Date().toISOString() } = {}) {
  const ctx = context && typeof context === 'object' ? context : {}
  const cleanNote = String(note || '').trim().slice(0, MAX_NOTE_LEN)
  const lines = [
    `Bug report filed from Feather screenshot button on ${filedAt}.`,
    '',
    'What the user reported:',
    cleanNote || '(No note entered — inspect the attached screenshot and context below.)',
    '',
    'Captured context:',
    `- Route: ${String(ctx.route || 'unknown').slice(0, 60)}${ctx.hash ? ` (${String(ctx.hash).slice(0, 120)})` : ''}`,
  ]
  if (ctx.sourceSessionId) {
    const srcTitle = ctx.sourceChatTitle ? `"${String(ctx.sourceChatTitle).slice(0, 100)}" ` : ''
    lines.push(`- Source chat: ${srcTitle}(${String(ctx.sourceSessionId).slice(0, 80)})`)
  }
  if (ctx.viewport) lines.push(`- Viewport: ${String(ctx.viewport).slice(0, 40)}`)
  const layout = ctx.layout
  if (layout && typeof layout === 'object') {
    const px = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : '?'
    lines.push(
      '- Installed app: ' + (layout.installed === true ? 'yes' : 'no'),
      `- Heights in CSS px: innerHeight ${px(layout.innerHeight)}, root ${px(layout.rootHeight)}, body ${px(layout.bodyHeight)}, screen ${px(layout.screenHeight)}`,
      `- Visual viewport: height ${px(layout.visualHeight)}, offsetTop ${px(layout.offsetTop)}, offsetLeft ${px(layout.offsetLeft)}`,
      '- Safe area (top, right, bottom, left): ' + [0,1,2,3].map(i => px(layout.safeArea?.[i])).join(', '),
    )
  }
  if (ctx.buildVersion) lines.push(`- Build: ${String(ctx.buildVersion).slice(0, 60)}`)
  if (ctx.userAgent) lines.push(`- User-Agent: ${String(ctx.userAgent).slice(0, 240)}`)
  if (Array.isArray(ctx.recentErrors) && ctx.recentErrors.length) {
    lines.push('- Recent console/page errors:')
    for (const err of ctx.recentErrors.slice(-MAX_ERRORS)) {
      const clean = String(err || '').trim().slice(0, 240)
      if (clean) lines.push(`  - ${clean}`)
    }
  }
  if (screenshotPath) {
    lines.push('', `[Attached image: ${screenshotPath}]`)
  }
  lines.push(
    '',
    'Task: inspect the screenshot and context, reproduce the issue, identify the root cause, and report or implement the smallest clean fix following AGENTS.md.',
  )
  return lines.join('\n')
}

export function createBugService({ config, chats, inbox, nowFn = () => Date.now() }) {
  async function fileBug({
    title = '',
    note = '',
    screenshotPath = null,
    context = {},
    agent = '',
    requestId = null,
  } = {}) {
    const cleanNote = String(note || '').trim().slice(0, MAX_NOTE_LEN)
    const cleanTitle = String(title || '').trim().slice(0, 120)
    const validatedScreenshot = validateScreenshotPath(screenshotPath, config.uploadsDir)
    if (!cleanNote && !cleanTitle && !validatedScreenshot) {
      throw httpError(400, 'bug note or screenshot is required')
    }
    const ctx = context && typeof context === 'object' ? context : {}
    const bugTitle = buildBugTitle({ title: cleanTitle, note: cleanNote, route: ctx.route })
    const filedAt = new Date(nowFn()).toISOString()
    const prompt = buildBugPrompt({ note: cleanNote, screenshotPath: validatedScreenshot, context: ctx, filedAt })

    const created = await chats.createChat({
      title: bugTitle,
      cwd: config.appDir,
      agent: String(agent || '').trim() || undefined,
      prompt,
      requestId: requestId ? String(requestId).slice(0, 80) : null,
    })

    const summary = cleanNote
      ? cleanNote.replace(/\s+/g, ' ').slice(0, 220)
      : `Screenshot captured on ${String(ctx.route || 'Feather')} — investigating in a separate bug chat.`

    const card = inbox.upsertCard({
      kind: 'needs_you',
      source: 'chat',
      sessionId: created.id,
      agent: created.agent,
      chatTitle: created.title,
      headline: bugTitle,
      summary,
      question: null,
      rawText: prompt,
      ...(validatedScreenshot ? { attachments: [{ type: 'image', title: 'Bug screenshot', target: validatedScreenshot }] } : {}),
      dedupeKey: requestId ? `bug:${String(requestId).slice(0, 80)}` : null,
      meta: {
        bugReport: true,
        route: String(ctx.route || 'unknown').slice(0, 60),
        sourceSessionId: ctx.sourceSessionId ? String(ctx.sourceSessionId).slice(0, 80) : null,
      },
    })

    return { ok: true, session: created, card }
  }

  return { fileBug }
}
