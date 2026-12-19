#!/usr/bin/env bash
# Idempotent setup script for Feather v3:
# checks prerequisites, installs backend/frontend deps, builds SPA,
# symlinks feather-cli & helper CLIs into ~/.local/bin, and creates default dirs.
set -euo pipefail

REPO_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
BIN_DIR="${FEATHER_BIN_DIR:-$HOME/.local/bin}"
STATE_DIR="${FEATHER_STATE_DIR:-$HOME/.feather/v3-state}"
PROJECTS_DIR="${FEATHER_PROJECTS_DIR:-$HOME/projects}"
WIKI_DIR="${FEATHER_WIKI_DIR:-$HOME/wiki}"
SKIP_DEPS="${FEATHER_SKIP_DEPS:-0}"

die() { echo "install.sh: $*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "node >= 22 is required"
command -v npm  >/dev/null 2>&1 || die "npm is required"
command -v tmux >/dev/null 2>&1 || die "tmux is required"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
[ "$NODE_MAJOR" -ge 22 ] || die "node >= 22 is required (found $(node -v))"

if [ "$SKIP_DEPS" != "1" ]; then
  echo "==> Installing backend dependencies"
  npm --prefix "$REPO_DIR" install

  echo "==> Installing frontend dependencies"
  npm --prefix "$REPO_DIR/frontend" install

  echo "==> Building frontend SPA"
  npm --prefix "$REPO_DIR" run build
fi

echo "==> Installing CLI symlinks into $BIN_DIR"
node "$REPO_DIR/scripts/install-cli.mjs" --bin-dir "$BIN_DIR"

echo "==> Ensuring default Feather directories"
mkdir -p "$STATE_DIR" "$PROJECTS_DIR" "$WIKI_DIR"
chmod 700 "$STATE_DIR" 2>/dev/null || true

echo "==> Detected agent harnesses on PATH"
found_any=0
for bin in agy claude codex omp; do
  if command -v "$bin" >/dev/null 2>&1; then
    echo "  ✓ $bin ($(command -v "$bin"))"
    found_any=1
  else
    echo "  - $bin (not found)"
  fi
done
[ "$found_any" -eq 1 ] || echo "  ! Warning: no agent harness binary found on PATH yet."

echo ""
echo "Feather v3 install complete."
echo "Start server: PORT=4875 FEATHER_STATE_DIR=\"$STATE_DIR\" node \"$REPO_DIR/server/index.js\""
echo "Verify CLI:   feather-cli health"
