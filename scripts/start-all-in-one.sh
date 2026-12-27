#!/bin/sh
set -eu

PUBLIC_PORT="${PORT:-3000}"
NEXT_PORT="${NEXT_PORT:-3002}"

if [ "$PUBLIC_PORT" = "$NEXT_PORT" ]; then
  echo "[all-in-one] ERROR: PORT ($PUBLIC_PORT) and NEXT_PORT ($NEXT_PORT) must differ." >&2
  exit 1
fi

NEXT_PID=""
SERVER_PID=""

is_alive() {
  [ -n "$1" ] || return 1
  kill -0 "$1" 2>/dev/null || return 1
  ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status" 2>/dev/null
}

cleanup() {
  trap - TERM INT
  # Drain Express first so in-flight proxied requests can finish against Next.js
  if is_alive "$SERVER_PID"; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    i=0
    while is_alive "$SERVER_PID" && [ "$i" -lt 6 ]; do
      sleep 1
      i=$((i + 1))
    done
    is_alive "$SERVER_PID" && kill -KILL "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if is_alive "$NEXT_PID"; then
    kill -TERM "$NEXT_PID" 2>/dev/null || true
    i=0
    while is_alive "$NEXT_PID" && [ "$i" -lt 5 ]; do
      sleep 1
      i=$((i + 1))
    done
    is_alive "$NEXT_PID" && kill -KILL "$NEXT_PID" 2>/dev/null || true
    wait "$NEXT_PID" 2>/dev/null || true
  fi
  exit 0
}

trap cleanup TERM INT

# Start Next.js standalone on internal loopback only
HOSTNAME="127.0.0.1" PORT="$NEXT_PORT" node /app/frontend/server.js &
NEXT_PID=$!

# Wait for Next.js to accept connections before starting Express (prevents boot-time 502s)
ready=0
attempt=0
while [ "$attempt" -lt 40 ]; do
  if ! is_alive "$NEXT_PID"; then
    echo "[all-in-one] Next.js exited before becoming ready." >&2
    wait "$NEXT_PID" || exit $?
    exit 1
  fi
  if wget -q --spider "http://127.0.0.1:${NEXT_PORT}/" 2>/dev/null; then
    ready=1
    break
  fi
  sleep 0.5
  attempt=$((attempt + 1))
done

if [ "$ready" -ne 1 ]; then
  echo "[all-in-one] Timed out waiting for Next.js on 127.0.0.1:${NEXT_PORT}." >&2
  cleanup
fi

# Start Express + Socket.IO on public port with internal fallback proxy to Next.js
PORT="$PUBLIC_PORT" NEXT_INTERNAL_URL="http://127.0.0.1:${NEXT_PORT}" \
  node /app/server/dist/server/src/index.js &
SERVER_PID=$!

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
