# Replies and chat settings

Open **More** on a phone or **Settings** in the computer layout. **Longer jobs in sidecars** and **Live AI autocorrect** are optional. Each choice covers direct chats in this browser on this Feather installation. Both skip archived chats, automated chats, workers and active autopilot.

Both start off on a new installation. When you upgrade, a setting that was on in any chat carries over. You can turn it off here at any time.

## Reply and give feedback

Tap **Reply** on a response, then write in the normal composer. Remove the quote with **×**. A sent quote links back to the original if loaded and expands the excerpt otherwise.

Tap **Thumbs up** to mark a useful answer. Tap again to remove the mark. A tap alone starts no turn. The next regular composer send in that chat carries up to eight pending excerpts.

A reply draft lives in this tab. Thumb marks live in the browser's local storage for this Feather mount and chat. Once sent, the message includes the quoted ID and excerpt (up to 760 characters for a reply or 150 per thumb) as feedback in the transcript. Removing a mark later cannot retract text already sent.

If a voice reply fails to send, Feather keeps the recording and any completed transcription in browser storage when available. Check the chat before tapping **Retry**. Reconnecting alone will not send a recovered voice reply. **Download** saves a local copy.

## Hand a longer job to a sidecar

**Longer jobs in sidecars** adds a visible preference to ordinary messages in a direct chat. It asks the agent to answer quick questions there and delegate longer work. The agent decides when to use a worker. Workers can consume additional model allowance. This preference skips commands, automated chats, sidecar peers and active autopilot.

Run the following inside a driver chat to give one worker the latest human message and an assignment.

```sh
feather-cli sidecar spawn --role job --agent codex --source last \
  --task "Check the trail distances and report any discrepancies."
```

- Both `spawn` and `add --group <group-id>` accept `--agent`, `--model`, `--cwd` and `--source`. Model support depends on the selected harness. A queued worker can still fail to start. Check the sidecar room for activity.
- Use the exact source ID printed by the CLI to reuse the same request for a second worker. `last` is resolved at execution time. Selection covers the 500 most recent entries and skips tool output, setup messages and recognized automated notices.
- Only the selected worker gets the source in its opening prompt. This includes reply context or structured question answers. Likes and the delegation preference are excluded. The group task can be visible to others in the room. Keep it scoped.
- The serialized source is limited to 6,500 characters. Sensitive-content checks are heuristic. Omit `--source` to pass just the assignment. A handoff grants no additional permission.
- Run `feather-cli sidecar close --group <group-id>` from the driver chat to close the room.

## Set up optional live autocorrect

The operator must configure `FEATHER_TYPING_MODEL` with a model ID supported by the server's local Codex CLI. Leave it unset to disable the endpoint. Use a recent Node with native TypeScript support for both live correction and `--source`. Tested with Node 22.23.4 and Codex CLI 0.177.3.

1. Keep Feather on loopback or behind an authenticated reverse proxy. The route uses the existing API origin and read-only checks. Origin checks alone do not authenticate users. Anyone with server access could use the server account's allowance on a configured installation.
2. Ensure `codex` is on the server process's path and signed in with ChatGPT under its home directory. Set the model in the server environment at startup. `/api/health` advertises configuration. The first request checks the account and allowance.
3. Enable **Live AI autocorrect**. Type a sentence and continue typing. The composer checks finished words while the caret is at the end. Use **Undo** to reverse the latest change, or switch it off in settings to stop checks. Send never waits for a check.

When enabled, Feather sends unfinished prose (up to 250 characters), the chat title (90), up to three recent snippets (130 each) and a reply excerpt (220) to `/api/typing/check` and on to Codex. The prose filter can miss sensitive content. Leave correction off for confidential chats. Review edits before sending.

The same keyboard checks run on the server and in the composer. They can separate words when a thumb hits a nearby letter instead of the space bar. They reject changes to commands, dates and existing negatives. A narrow rule can recover a missed “not” after a stray period in a phrase such as “it is not always easy.” Review changes and use **Undo** if a guess was wrong.

The server uses a local Codex app-server process with ephemeral read-only threads, one request at a time. It checks for ordinary Codex usage and pauses at 85% used in either reported window, or when it cannot verify allowance. This leaves a usage reserve, with no monetary spending guarantee. The process stops after three idle minutes.

## Reproduce the checks

Run `npm run build`, `npm test` and `npm run test:e2e` with the repository's normal prerequisites plus Playwright Chromium and WebKit. The conversation tests use temporary transcripts, simulated microphone input, and controlled correction and delivery responses. The HTTP and Codex protocol tests require no account.
