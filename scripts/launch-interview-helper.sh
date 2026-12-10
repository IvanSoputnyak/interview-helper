#!/usr/bin/env bash
# Starts the server (unless it is already running) and opens the Mac app; the desktop icon runs this.
# Uses node and open from PATH. On failure it prints one plain-words line (plus log lines) to stderr and exits 1.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MAC_APP="$ROOT_DIR/dist/InterviewHelperMac.app"
ENV_FILE="$ROOT_DIR/.env"
LOG_FILE="$ROOT_DIR/data/server.log"
# Same default as server.js (DEFAULT_PORT) when .env leaves PORT empty.
DEFAULT_PORT=80
# Overridable only so tests need not wait the full time.
START_WAIT_SECONDS="${IH_START_WAIT_SECONDS:-15}"
POLL_INTERVAL_SECONDS=0.5
POLLS_PER_SECOND=2 # must equal 1 / POLL_INTERVAL_SECONDS
LOG_LINES_ON_FAILURE=5

fail() {
  echo "$1" >&2
  exit 1
}

# PORT from .env, the file server.js reads it from (dotenv), else the server's default. Like dotenv, it allows quotes
# around the value and a " # comment" after it.
server_port() {
  local port=""
  if [[ -f "$ENV_FILE" ]]; then
    port="$(sed -n 's/^[[:space:]]*PORT[[:space:]]*=[[:space:]]*//p' "$ENV_FILE" | tail -n 1 |
      sed -E 's/[[:space:]]+#.*$//' | tr -d "\"' \r")"
  fi
  port="${port:-$DEFAULT_PORT}"
  [[ "$port" =~ ^[0-9]+$ ]] || fail "PORT in .env must be a number (it is \"$port\")."
  echo "$port"
}

# Reads the whole reply first: piping curl into grep -q can fail under pipefail when grep stops reading early.
server_is_up() {
  local health
  health="$(curl -fsS -m 1 "http://127.0.0.1:$1/api/health" 2>/dev/null)" || return 1
  [[ "$health" == *'"ok":true'* ]]
}

# Run as $(start_server), so the cd stays in that subshell. Only the node command goes to the background: backgrounding
# a compound command (cd && node) forks an extra bash that keeps the caller's output pipe open, so the icon never
# finishes. stdin, stdout and stderr are not inherited, so the server keeps running after the icon's launch ends.
start_server() {
  mkdir -p "$(dirname "$LOG_FILE")"
  cd "$ROOT_DIR"
  nohup node server.js </dev/null >"$LOG_FILE" 2>&1 &
  echo $!
}

wait_for_server() {
  local port="$1" server_pid="$2" poll
  for ((poll = 0; poll < START_WAIT_SECONDS * POLLS_PER_SECOND; poll++)); do
    server_is_up "$port" && return 0
    kill -0 "$server_pid" 2>/dev/null || break
    sleep "$POLL_INTERVAL_SECONDS"
  done
  # A server that is still running but never answered would block the port for the next try.
  kill "$server_pid" 2>/dev/null || true
  fail "The server did not start. Last lines of $LOG_FILE:
$(tail -n "$LOG_LINES_ON_FAILURE" "$LOG_FILE")"
}

[[ "$START_WAIT_SECONDS" =~ ^[1-9][0-9]*$ ]] || fail "IH_START_WAIT_SECONDS must be a whole number of seconds."
[[ -d "$MAC_APP" ]] || fail "The Mac app is not built yet. In the interview-helper folder run: make mac-app-debug"
command -v node >/dev/null || fail "Node.js is not installed (needed for the server). Install it from nodejs.org."
[[ -d "$ROOT_DIR/node_modules" ]] || fail "The server's packages are missing. In the interview-helper folder run: make install"

port="$(server_port)"
if ! server_is_up "$port"; then
  server_pid="$(start_server)"
  wait_for_server "$port" "$server_pid"
fi
open "$MAC_APP"
