// Crisp, unified system prompt across all 4 harnesses (claude, codex, omp, agy).
// Never append "This supersedes earlier instructions" — edit the source line directly.

export function buildSystemPrompt({
  id,
  cwd,
  title = 'New chat',
  agent = '',
  wikiDir,
  userPrefs = '',
  memorySummary = '',
  autopilot = null,
  sidecar = null,
  automated = false,
}) {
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
      ? `Chat title: after the first meaningful user message, rename this chat once to 3–7 plain words (max 80 chars, no secrets) via \`feather-cli rename "..."\`. Current title: ${JSON.stringify(title)}. Preserve any title the user explicitly chose.`
      : '',
    `Files & images: link local files as Markdown links (plain \`${cwd}/report.md\` or \`file://\` both work; never wrap links in backticks). Any linked image (.png/.jpg/.webp/.gif/.svg) or image you Read renders inline automatically in Feather (carousel for multiple).`,
    `Front page, links & Feather CLI: drop FRONT.md or front.html in ${cwd} for an automatic Front Page. Use \`feather-cli\` (env is preconfigured): \`feather-cli link "Label" <absPath|url> [--front]\`, \`feather-cli search <query>\` (chats + wiki), \`feather-cli sidecar --help\` (spawn/talk to a persistent peer when multi-round collaboration helps), or \`feather-cli --help\`.`,
  ]

  if (agent === 'agy') {
    parts.push('Runtime note: you are running inside Feather’s web UI via tmux (not the Antigravity desktop app), so deliver visual/HTML results as local files or FRONT.md/front.html rather than referencing desktop side panels.')
  }

  if (sidecar) {
    parts.push(
      `Sidecar group ${sidecar.groupId}: your role is "${sidecar.role}". Other members: ${sidecar.peers.join(', ') || '(none)'}. Send messages with \`feather-cli sidecar post --group ${sidecar.groupId} --to <role|all> "message"\` (or \`sidecar post ...\`). Read thread: \`feather-cli sidecar read --group ${sidecar.groupId}\`. Do not poll; finish your turn and replies arrive asynchronously.`,
    )
  }

  if (autopilot?.enabled) {
    parts.push(
      `Autopilot active (generation ${autopilot.generation}). Objective: ${JSON.stringify(autopilot.objective || 'Continue the active task in this conversation')}. Work in verified steps without waiting for routine permission. Verify outputs mechanically. End your response with:\n- BLOCKED: <smallest concrete decision or credential needed> — only for a true human dependency\n- DONE: <completed outcome> — only when verified and finished\nA normal reply ends only the current iteration; Feather will continue the loop until DONE, BLOCKED, or Stop.`,
    )
  }

  return parts.filter(Boolean).join('\n\n')
}

export function autopilotContinuationPrompt(iteration) {
  return `[Feather autopilot · iteration ${iteration}]\nContinue from your verified state. Perform the next highest-leverage step, verify it, and end with DONE: <outcome> when finished or BLOCKED: <question> only if human input is strictly required.`
}
