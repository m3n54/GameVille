#!/bin/sh
set -eu

PUBLIC_PORT="${PORT:-3000}"
NEXT_PORT="${NEXT_PORT:-3002}"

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

# Watch both child processes; stop sibling and exit non-zero if either dies
while kill -0 "$NEXT_PID" 2>/dev/null && kill -0 "$SERVER_PID" 2>/dev/null; do
  sleep 1 &
  wait $! || true
done

STATUS=0
if ! kill -0 "$SERVER_PID" 2>/dev/null; then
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
