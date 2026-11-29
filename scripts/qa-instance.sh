#!/usr/bin/env bash
# Isolated Feather v3 QA sandbox on 127.0.0.1:4879.
# Never touches live Feather v2 (:3300) or live Feather v3 (:4875 / ~/.feather/v3-state).
set -euo pipefail

REPO_DIR="/home/user/projects/feather-v3"
QA_ROOT="/tmp/feather-v3-qa"
QA_PORT="${QA_PORT:-4879}"
PID_FILE="$QA_ROOT/server.pid"
LOG_FILE="$QA_ROOT/server.log"

mkdir -p "$QA_ROOT/state" "$QA_ROOT/wiki" "$QA_ROOT/projects"

is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid=$(cat "$PID_FILE" 2>/dev/null || true)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

kill_qa_tmux() {
  local chats="$QA_ROOT/state/chats.json"
  [ -f "$chats" ] || return 0
  python3 - "$chats" <<'PY'
import json, subprocess, sys
try:
    data = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(0)
for sid, meta in (data or {}).items():
    if isinstance(meta, dict) and meta.get("ownedByV3"):
        name = f"feather-{sid[:8]}"
        subprocess.run(["tmux", "kill-session", "-t", f"={name}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
PY
}

start_server() {
  if is_running; then
    echo "qa-instance already running (pid $(cat "$PID_FILE")) on http://127.0.0.1:$QA_PORT"
    return 0
  fi
  (
    cd "$REPO_DIR"
    setsid env \
      HOST=127.0.0.1 \
      PORT="$QA_PORT" \
      FEATHER_STATE_DIR="$QA_ROOT/state" \
      FEATHER_WIKI_DIR="$QA_ROOT/wiki" \
      FEATHER_PROJECTS_DIR="$QA_ROOT/projects" \
      FEATHER_DEFAULT_AGENT=agy \
      FEATHER_STANDBY_POOL=1 \
      FEATHER_VOICE=0 \
      FEATHER_REAP_OWNED_ONLY=1 \
      node server/index.js >>"$LOG_FILE" 2>&1 </dev/null &
    echo $! >"$PID_FILE"
  )
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 1 "http://127.0.0.1:$QA_PORT/api/health" >/dev/null 2>&1; then
      echo "qa-instance started (pid $(cat "$PID_FILE")) on http://127.0.0.1:$QA_PORT"
      return 0
    fi
    sleep 0.25
  done
  echo "qa-instance failed to become healthy; tail of $LOG_FILE:" >&2
  tail -n 30 "$LOG_FILE" >&2 || true
  exit 1
}

stop_server() {
  if is_running; then
    local pid
    pid=$(cat "$PID_FILE")
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.15
    done
    kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
  echo "qa-instance stopped"
}

case "${1:-status}" in
  start) start_server ;;
  stop) stop_server ;;
  restart) stop_server; start_server ;;
  reset)
    stop_server
    kill_qa_tmux
    rm -rf "$QA_ROOT/state" "$QA_ROOT/wiki" "$QA_ROOT/projects" "$LOG_FILE"
    mkdir -p "$QA_ROOT/state" "$QA_ROOT/wiki" "$QA_ROOT/projects"
    start_server
    ;;
  cleanup-tmux)
    kill_qa_tmux
    echo "cleaned up QA-owned tmux sessions"
    ;;
  status)
    if is_running; then
      echo "running (pid $(cat "$PID_FILE"))"
      curl -fsS --max-time 2 "http://127.0.0.1:$QA_PORT/api/health" || true
      echo ""
    else
      echo "stopped"
      exit 1
    fi
    ;;
  logs)
    tail -n "${2:-80}" "$LOG_FILE" 2>/dev/null || true
    ;;
  *)
    echo "usage: $0 {start|stop|restart|reset|cleanup-tmux|status|logs [n]}" >&2
    exit 1
    ;;
esac
