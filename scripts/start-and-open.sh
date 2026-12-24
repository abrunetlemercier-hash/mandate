#!/usr/bin/env bash
# Start Mandate and open it in the browser. If it already runs, just open the browser.
# PORT (default 4317) is the same variable the server reads. MANDATE_NO_OPEN=1 skips the browser.
set -euo pipefail

PORT="${PORT:-4317}"
URL="http://127.0.0.1:${PORT}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

answers() { curl -fs -o /dev/null --max-time 2 "$URL/"; }

open_browser() {
  [ "${MANDATE_NO_OPEN:-}" = "1" ] && return 0
  if command -v open >/dev/null 2>&1; then open "$URL" || true
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true
  else echo "Open $URL in your browser."; fi
}

if answers; then
  echo "Mandate is already running at $URL, opening it."
  open_browser
  exit 0
fi

# Make node available when it was installed through nvm.
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; }
if ! node_ok && [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  set +eu
  # shellcheck disable=SC1091
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  nvm use 22 >/dev/null 2>&1
  set -eu
fi
node_ok || { echo "Mandate needs Node 22 or newer. Run the installer again or get Node from https://nodejs.org"; exit 1; }

cd "$DIR"
echo "Starting Mandate at $URL (Ctrl+C stops it)."
npm start &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' INT TERM EXIT

for _ in $(seq 1 30); do
  answers && break
  kill -0 "$SERVER_PID" 2>/dev/null || { echo "The server stopped before it was ready."; exit 1; }
  sleep 1
done
if answers; then open_browser; else echo "The server did not answer within 30 s; open $URL once it is up."; fi

wait "$SERVER_PID"
