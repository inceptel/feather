# Feather v3

Clean, first-principles rewrite of Feather — a mobile-first web UI and local server for running and orchestrating `tmux`-backed AI coding agents (**Claude Code**, **Codex**, **OMP**, and **Antigravity (`agy`)**) from one place.

## Highlights

- [**Live replies**](./docs/live-replies.md) let you run a local HTML page in a message, pin it while chatting, or attach a time-stamped frame from a video to your next draft.
- **Compact, modular codebase:** small modules, real ES module tests, zero `vm.runInContext` hacks.
- **4 equal harness adapters** (`server/harnesses/{claude,codex,omp,agy}.js`): unified transcript parsing, live SSE streaming, diffs, usage accounting, and structured turn-end detection.
- **Unified Inbox + pluggable 1-shot LLM gateway** (`server/core/llm.js`, `server/core/inbox.js`): crisp cards for finished turns, blocked Autopilot runs, and Caretaker digests, with links to the original chats. Opening the chat archives updates and marks questions read. Questions stay in Needs you until answered or archived. If the local OMP Auth Gateway is installed, Feather uses it for summaries. Otherwise it builds cards from the reply text. Set `FEATHER_LLM_GATEWAYS` to opt into an OpenAI-compatible gateway such as OpenRouter. An empty array disables model summaries.
- Each chat can use its own project folder, **Front Page** (`FRONT.md` or `front.html`), links, **Sidecar** rooms across all four harnesses and **Autopilot**. The sidebar includes **Wiki** (`~/wiki`), **Jobs** (`command` and `chat`), **Usage**, **Files** and **Terminal** (`ghostty-web` and `node-pty`). Set up your first proxy link in **Settings**.
- **Safe side-by-side operation:** isolated state directory (`FEATHER_STATE_DIR`) and `FEATHER_REAP_OWNED_ONLY=1` so v3 can run on its own port (default `4875`) behind a subpath proxy (`/v3/`) without disturbing an existing Feather v2 instance.

Learn how to [reply in context and set up chat helpers](./docs/chat-helpers.md).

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

- **Chats** shows pinned chats first, then the rest by day, newest first. A dot on the icon means the chat is live. A dot beside the time means there’s new activity since you last opened it. **Draft** marks an unsent message.
- Tap **Chats** again to refresh. Search includes automated and helper chats. To include them in the list too, tap **Show automated and helper chats** at the bottom.
- Open the three dots in a chat for **Terminal**, **Files**, **Find in chat** and other actions. **Open files** shows up to three files or links. If there are more, open the full list to see them newest first. **Undo** restores the list after **Close all**.
- Tap **+** to choose a photo or file. You can also paste text or files into the message. The microphone appears when recording and transcription are available.
- [Live replies](docs/live-replies.md) let you run a local page or review a video inside a message. Pin it while you type or attach a paused frame to your next message. Use **Full screen** in a video or PDF.
- The open chat shows the model beside the agent when available. **Last** means the most recent recorded model. **Selected** means the launch choice is still unconfirmed.
- Open [**More**](docs/examples/phone-alerts-more.png) for display and chat settings, archived chats and **Computer layout**. On a phone, the back arrow in Wiki, Jobs and Files returns to **More**. Choose **Phone layout** at the top of the computer sidebar to keep reading the same chat.
- **Phone alerts** start off. On iPhone, open Feather from the Home Screen first. Choose **Phone alerts** in **More** or in desktop **Settings** to turn them on, [send a test or remove a device](docs/examples/phone-alerts-devices.png). If an earlier service sends alerts to this phone, **Switch alerts to Feather** replaces it on this device. Your lock screen may show the chat title and part of the reply.
- Chat snapshots, drafts and reading positions may persist in this browser profile. Sending and loading new content require a connection. The service worker provides a reconnect screen and does not cache API responses.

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
| `FEATHER_OMP_AUTH_GATEWAY_URL` | `http://127.0.0.1:4000` | Local summary gateway, discovered when its token file exists |
| `FEATHER_LLM_GATEWAYS` | *(local OMP if configured)* | JSON array of `{ name, url, tokenEnv/tokenFile, model }` gateways. Use `[]` for plain summaries. |
| `FEATHER_TYPING_MODEL` | *(unset)* | Optional Codex model for [live autocorrect](./docs/chat-helpers.md#set-up-optional-live-autocorrect) |
| `FEATHER_DEEPGRAM_API_KEY` | *(env or keyvault)* | Optional Deepgram key for voice memo transcription |
| `FEATHER_OPENAI_API_KEY` | *(env or keyvault)* | Optional Whisper transcription for voice input when no Deepgram key is configured. Audio goes to OpenAI when this fallback is used. |
