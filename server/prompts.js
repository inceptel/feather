// Crisp, non-contradicting system prompts (~600 tokens vs 3,100+ in v2).
// Never append "This supersedes earlier instructions" — edit the source line.

export function buildSystemPrompt({ id, cwd, title = 'New chat', port, wikiDir, userPrefs = '', memorySummary = '', autopilot = null, sidecar = null, automated = false }) {
  const parts = [
    `[Feather chat ${id}]`,
    `Workspace: ${cwd}. Keep drafts, scripts, and outputs here.`,
    wikiDir
      ? `Shared wiki: ${wikiDir}. Read ${wikiDir}/Home.md first when prior context helps. Publish only verified, lasting knowledge; preserve unrelated edits.`
      : '',
    userPrefs
      ? `User preferences (human-edited in ${wikiDir}/PREFS.md — follow these defaults unless explicit instructions say otherwise):\n${userPrefs}`
      : '',
    memorySummary
      ? `Memory summary (advisory heuristics — current repo state and explicit user instructions always win; full log in ${wikiDir}/MEMORY.md):\n${memorySummary}`
      : '',
    (!sidecar && !automated)
      ? `Chat title: after the first meaningful user message, rename this chat once to 3–7 plain words (max 80 chars, no secrets) via:\ncurl -sS -X POST http://127.0.0.1:${port}/api/sessions/${id}/rename -H 'Content-Type: application/json' -d '{"title":"..."}'\nCurrent title: ${JSON.stringify(title)}. Preserve any title the user explicitly chose.`
      : '',
    `File references: link local files as Markdown links with the short name and full absolute path, e.g. [report.md](${cwd}/report.md). Never wrap links in backticks.`,
    `Front page & links: drop a FRONT.md or front.html in ${cwd} and Feather automatically shows it as this chat's live Front Page. To add extra files or web URLs to the Links tab, POST JSON to http://127.0.0.1:${port}/api/internal/sessions/${id}/links with header "X-Feather-Bridge-Token: $FEATHER_BRIDGE_TOKEN" and body {"action":"add","label":"Short name","target":"/abs/path or https://...","front":false}.`,
  ]

  if (sidecar) {
    parts.push(
      `Sidecar group ${sidecar.groupId}: your role is "${sidecar.role}". Other members: ${sidecar.peers.join(', ') || '(none)'}. Send messages with: sidecar post --group ${sidecar.groupId} --to <role|all> "message". Read thread: sidecar read --group ${sidecar.groupId}. Do not poll; finish your turn and replies arrive asynchronously.`
    )
  }

  if (autopilot?.enabled) {
    parts.push(
      `Autopilot active (generation ${autopilot.generation}). Objective: ${JSON.stringify(autopilot.objective || 'Continue the active task in this conversation')}. Work in verified steps without waiting for routine permission. Verify outputs mechanically. End your response with:\n- BLOCKED: <smallest concrete decision or credential needed> — only for a true human dependency\n- DONE: <completed outcome> — only when verified and finished\nA normal reply ends only the current iteration; Feather will continue the loop until DONE, BLOCKED, or Stop.`
    )
  }

  return parts.filter(Boolean).join('\n\n')
}

export function autopilotContinuationPrompt(iteration) {
  return `[Feather autopilot · iteration ${iteration}]\nContinue from your verified state. Perform the next highest-leverage step, verify it, and end with DONE: <outcome> when finished or BLOCKED: <question> only if human input is strictly required.`
}
