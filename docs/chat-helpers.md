# Ask, Reply and chat helpers

Ask finds a chat from what you want to do. Reply keeps the message you mean in view. Both work with the usual Feather setup. **Longer jobs in sidecars** and **Live AI autocorrect** start off. Choose either under **Chat actions → Chat helpers** for the current chat in this browser.

## Find a chat while typing

Open **Ask** in the top bar or press **Ctrl K** or **⌘ K**. For a chat called *Juniper field guide*, try any of these.

| Input | Action after confirming the destination |
| --- | --- |
| `Open Juniper field guide` | Open the chat. |
| `Where is the cover for the Juniper field guide?` | Send that question and go to the chat. |
| `Juniper field guide: Export the cover.` | Send only “Export the cover.” |

**Open** always takes you there without sending. The arrow shows the matching choices when there is no clear winner. A late match cannot turn an unanswered Enter into a send. Check the destination and choose a row if names are similar. The composer draft in each chat stays separate.

- Ask checks names and folders while you type. It requests up to 2,000 recent sessions and excludes archived chats, workers, automated chats, active autopilot and placeholder titles. It can preload the last 16 messages of a likely chat into memory. Search and preload do not start an agent turn.
- Without a clear match, Ask may send up to three topic words or a short phrase to the server's message index **before submission**. These GET query terms may appear in server or proxy logs. The filter for sensitive input is a heuristic. Keep private details out of Ask.
- The mic uses browser speech recognition where available. Your browser may send audio to its provider. If live dictation fails, tap again to record. Browsers without recognition start in recording mode. Recording uses Feather's configured Deepgram transcription, up to 25 seconds, and may incur costs. Review the text and destination before sending.
- After an unconfirmed send, check the chat before using **Retry**. This tab can keep the pending request for up to a day. Retry checks the destination again and reuses the same body and message ID. Reloading alone never resends it.

## Reply and give feedback

Tap **Reply** on a response, then write in the normal composer. Remove the quote with **×**. A sent quote links back to the original if loaded and expands the excerpt otherwise.

Tap **Thumbs up** to mark a useful answer. Tap again to remove the mark. A tap alone starts no turn. The next regular composer send in that chat carries up to eight pending excerpts. Ask leaves the composer's pending feedback alone.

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
3. Enable **Live AI autocorrect** in **Chat helpers**. Type a sentence and continue typing. The composer checks finished words while the caret is at the end. Use **Undo** to reverse the latest change, or tap **AI on ×** to turn checks off. Send never waits for a check.

When enabled, Feather sends unfinished prose (up to 250 characters), the chat title (90), up to three recent snippets (130 each) and a reply excerpt (220) to `/api/typing/check` and on to Codex. The prose filter can miss sensitive content. Leave correction off for confidential chats. Review edits before sending.

The server uses a local Codex app-server process with ephemeral read-only threads, one request at a time. It checks for ordinary Codex usage and pauses at 85% used in either reported window, or when it cannot verify allowance. This leaves a usage reserve, with no monetary spending guarantee. The process stops after three idle minutes.

## Reproduce the checks

Run `npm run build`, `npm test` and `npm run test:e2e` with the repository's normal prerequisites plus Playwright Chromium and WebKit. The conversation tests use temporary transcripts, simulated microphone input, and controlled correction and delivery responses. The HTTP and Codex protocol tests require no account.
