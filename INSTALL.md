# Installing Feather v3

## Prerequisites

- **Node.js ≥ 22** and **npm**
- **tmux** (3.4+ recommended)
- At least one supported agent CLI on `PATH`: `agy` (Antigravity), `claude` (Claude Code), `codex`, or `omp`

## One-Command Install

```bash
git clone https://github.com/inceptel/feather.git feather-v3
cd feather-v3
./scripts/install.sh
```

`scripts/install.sh` is idempotent and performs:
1. Prerequisite checks (`node >= 22`, `npm`, `tmux`, available agent binaries)
2. `npm install`, `npm --prefix frontend install`, and `npm run build`
3. CLI installation (`npm run install:cli`) into `~/.local/bin`
4. Creation of default directories (`~/.feather/v3-state`, `~/projects`, `~/wiki`)

Pass `FEATHER_SKIP_DEPS=1 ./scripts/install.sh` to re-run checks and CLI linking without reinstalling `node_modules`.

## CLI Installation (`feather-cli` & helpers)

Feather provides a local CLI for chats, links, FTS5 search, and sidecars:

```bash
npm run install:cli
# or custom bin dir:
node scripts/install-cli.mjs --bin-dir "$HOME/.local/bin"
```

This symlinks the following executables from `bin/` into `~/.local/bin`:
- `feather-cli` — main CLI (`rename`, `link`, `unlink`, `search`, `chats`, `read`, `send`, `sidecar`, `health`)
- `sidecar` — legacy/shell sidecar helper
- `feather-instance` — active loopback instance resolver (`4875` → `4870` → `3300`)
- `feather-search` — direct FTS5 transcript + wiki search helper

**Automatic PATH & boot recovery:**
- On every server boot (unless `FEATHER_READ_ONLY=1`), `server/index.js` runs `ensureCliLinks()` so `~/.local/bin` symlinks stay pointed at the active checkout without clobbering unrelated regular files.
- Every spawned agent tmux pane automatically receives `PATH="$HOME/.local/bin:$PATH"`, `FEATHER_URL`, `FEATHER_SESSION_ID`, and `FEATHER_BRIDGE_TOKEN`, so `feather-cli` works inside chats even if your login shell doesn’t export `~/.local/bin`.

If you want `feather-cli` in your interactive shell too, make sure `~/.local/bin` is on your `PATH`:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

### Quick CLI Check

```bash
feather-cli health
feather-cli chats --limit 10
feather-cli search "topic"
feather-cli --help
```

## Running the Server

### Direct (local)

```bash
PORT=4875 HOST=127.0.0.1 FEATHER_STATE_DIR="$HOME/.feather/v3-state" node server/index.js
```

Open `http://127.0.0.1:4875/`.

### Under `supervisord` (production)

Always bind `HOST=127.0.0.1` behind an auth proxy (e.g. Caddy + Authelia) and set `FEATHER_PUBLIC_ORIGIN`:

```ini
[program:feather-v3]
command=node server/index.js
directory=/home/user/projects/feather-v3
environment=PORT="4875",HOST="127.0.0.1",HOME="/home/user",FEATHER_STATE_DIR="/home/user/.feather/v3-state",FEATHER_PUBLIC_ORIGIN="https://feather.example.com",FEATHER_DEFAULT_AGENT="agy",PATH="/home/user/.local/bin:/usr/local/bin:/usr/bin:/bin"
autostart=true
autorestart=true
stopasgroup=true
killasgroup=true
```

## Shared Harness Prompts & Preferences

All 4 harnesses (`agy`, `claude`, `codex`, `omp`) receive the same Feather runtime prompt from `server/prompts.js`:
- Edit `~/wiki/PREFS.md` to set preferences for new chats.
- If present, `~/wiki/memory_summary.md` supplies up to 2,400 characters of additional context after preferences. You can edit both pages in Wiki. Feather does not generate or update summaries.
- **Per-chat Front Page:** drop `FRONT.md` or `front.html` into a chat's workspace folder, or run `feather-cli link "Label" /abs/path --front`.

## Running Tests

```bash
npm test          # unit & HTTP integration tests
npm run test:e2e  # Playwright browser E2E suite
```
