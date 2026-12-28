# Feather v3

Clean, first-principles rewrite of Feather — a mobile-first web UI and local server for running and orchestrating `tmux`-backed AI coding agents (**Claude Code**, **Codex**, **OMP**, and **Antigravity (`agy`)**) from one place.

## Highlights

- [**Live replies**](./docs/live-replies.md) let you run a local HTML page in a message, pin it while chatting, or attach a time-stamped frame from a video to your next draft.
- **Compact, modular codebase:** small modules, real ES module tests, zero `vm.runInContext` hacks.
- **4 equal harness adapters** (`server/harnesses/{claude,codex,omp,agy}.js`): unified transcript parsing, live SSE streaming, diffs, usage accounting, and structured turn-end detection.
- **Unified Inbox + pluggable 1-shot LLM gateway** (`server/core/llm.js`, `server/core/inbox.js`): crisp cards for finished turns, blocked Autopilot runs, and Caretaker digests, with direct replies routed straight into the owning chat. Defaults to local OMP Auth Gateway (`http://127.0.0.1:4000`) → OpenRouter fallback, or any OpenAI-compatible gateway chain via `FEATHER_LLM_GATEWAYS`.
- **Daily-driver workspace:** per-chat project folders, **Front Pages & Links** (auto-detects `FRONT.md` / `front.html`), **Proxy Quick Links**, **Sidecar** multi-peer rooms across all 4 harnesses, **Shared Wiki** (`~/wiki`), single-generation **Autopilot**, **Scheduler** (`command` + `chat` rules), **Costs**, **Files / Uploads / Deepgram Voice Memos**, and **Terminal** (`ghostty-web` + `node-pty`).
- **Safe side-by-side operation:** isolated state directory (`FEATHER_STATE_DIR`) and `FEATHER_REAP_OWNED_ONLY=1` so v3 can run on its own port (default `4875`) behind a subpath proxy (`/v3/`) without disturbing an existing Feather v2 instance.

Learn how to [find a chat with Ask, reply in context and set up optional chat helpers](./docs/chat-helpers.md).

## Quick Start

Run the one-command installer (see [INSTALL.md](./INSTALL.md) for prerequisites, `feather-cli`, `supervisord`, and prompt configuration):

```bash
git clone https://github.com/inceptel/feather.git feather-v3
cd feather-v3
./scripts/install.sh
PORT=4875 FEATHER_STATE_DIR="$HOME/.feather/v3-state" node server/index.js
```

Open `http://127.0.0.1:4875/`. `scripts/install.sh` (and `npm run install:cli`) symlinks `feather-cli`, `sidecar`, `feather-instance`, and `feather-search` into `~/.local/bin`; Feather also auto-verifies those symlinks on boot and prepends `~/.local/bin` to `PATH` inside every agent pane.

## Using Feather on a phone

Open Feather over HTTPS and choose **Add to Home Screen** in Safari or **Install** in Chrome. The phone layout also works in a browser. Use `?layout=mobile` or `?layout=desktop` to choose a layout explicitly.

- **Chats** brings together recent, live and pinned conversations. Search can jump to an older message. A chat’s **Tabs** keep its files, links and previews together. Use **Full screen** in a video or PDF.
- [Live replies](docs/live-replies.md) let you run a local page or review a video inside a message. Pin it while you type, share new files with it or attach a paused frame to your next message.
- **Quick send** opens an existing conversation and sends it a short instruction. Try typing `Budget: Check the latest numbers`. A colon separates the title from the exact message. When speaking, end with “go” to send or pause to review. If several chats match, choose one. On desktop use **Cmd+K** or **Ctrl+K**.
- The model appears beside the harness when available. **Last** means the most recent recorded model. **Selected** means the launch choice is still unconfirmed.
- **Full layout** in the chat menu opens the desktop controls. **Triage** in the phone Inbox opens the full Inbox.
- Chat snapshots, drafts and tab positions may persist in this browser profile. Sending and loading new content require a connection. The service worker provides a reconnect screen and does not cache API responses.

## Subpath Reverse Proxy (Caddy example)

Feather v3 works identically at `/` or `/v3/`:

```caddy
handle /v3 {
    redir * /v3/ permanent
}
handle_path /v3/* {
    reverse_proxy 127.0.0.1:4875 {
        flush_interval -1
    }
}
```

## Key Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `4875` / `127.0.0.1` | Listen port and bind address (**Security:** always keep `HOST=127.0.0.1` behind an auth proxy like Authelia; binding a non-loopback address exposes an unauthenticated shell) |
| `FEATHER_PUBLIC_ORIGIN` | *(none)* | External origin allowed by Host/Origin guard behind a reverse proxy (e.g. `https://feather.example.com`) |
| `FEATHER_STATE_DIR` | `~/.feather/v3-state` | Isolated JSON state, uploads, cache, sidecars |
| `FEATHER_PROJECTS_DIR` | `~/projects` | Default root for per-chat folders |
| `FEATHER_WIKI_DIR` | `~/wiki` | Shared markdown wiki directory |
| `FEATHER_DEFAULT_AGENT` | `claude` | Default harness (`claude`, `codex`, `omp`, `agy`) |
| `FEATHER_REAP_OWNED_ONLY` | `1` | Only reap/stop `tmux` panes created by v3 |
| `FEATHER_IDLE_MS` | `3600000` (1h) | Idle `tmux` reaper timeout |
| `FEATHER_AUTOPILOT_MAX_ITERATIONS` | `50` | Max autopilot continuation turns before pausing (`0` = unlimited) |
| `FEATHER_OMP_AUTH_GATEWAY_URL` | `http://127.0.0.1:4000` | Primary 1-shot OpenAI-compatible gateway |
| `FEATHER_LLM_GATEWAYS` | *(auto)* | JSON array of `{ name, url, tokenEnv/tokenFile, model }` gateways |
| `FEATHER_TYPING_MODEL` | *(unset)* | Optional Codex model for [per-chat live autocorrect](./docs/chat-helpers.md#set-up-optional-live-autocorrect) |
| `FEATHER_DEEPGRAM_API_KEY` | *(env or keyvault)* | Optional Deepgram key for voice memo transcription |
| `FEATHER_OPENAI_API_KEY` | *(env or keyvault)* | Optional Whisper transcription for voice input when no Deepgram key is configured. Audio goes to OpenAI when this fallback is used. |
