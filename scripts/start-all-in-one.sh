#!/bin/sh
set -eu

PUBLIC_PORT="${PORT:-3000}"
NEXT_PORT="${NEXT_PORT:-3002}"

is_alive() {
  kill -0 "$1" 2>/dev/null || return 1
  ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status" 2>/dev/null
}

# Start Next.js standalone on internal loopback only
HOSTNAME="127.0.0.1" PORT="$NEXT_PORT" node /app/frontend/server.js &
NEXT_PID=$!

# Start Express + Socket.IO on public port with internal fallback proxy to Next.js
PORT="$PUBLIC_PORT" NEXT_INTERNAL_URL="http://127.0.0.1:${NEXT_PORT}" \
  node /app/server/dist/server/src/index.js &
SERVER_PID=$!

cleanup() {
  trap - TERM INT
  kill -TERM "$SERVER_PID" "$NEXT_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  wait "$NEXT_PID" 2>/dev/null || true
  exit 0
}

trap cleanup TERM INT

# Watch both child processes (zombie-aware for PID 1); stop sibling and exit non-zero if either dies
while is_alive "$NEXT_PID" && is_alive "$SERVER_PID"; do
  sleep 1 &
  wait $! || true
done

STATUS=0
if ! is_alive "$SERVER_PID"; then
  wait "$SERVER_PID" || STATUS=$?
  echo "[all-in-one] Backend server exited (code $STATUS), stopping Next.js..." >&2
  kill -TERM "$NEXT_PID" 2>/dev/null || true
  wait "$NEXT_PID" 2>/dev/null || true
else
  wait "$NEXT_PID" || STATUS=$?
  echo "[all-in-one] Next.js server exited (code $STATUS), stopping backend server..." >&2
  kill -TERM "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
fi

if [ "$STATUS" -eq 0 ]; then
  STATUS=1
fi
exit "$STATUS"
