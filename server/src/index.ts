import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import type { ClientToServerEvents, ServerToClientEvents, SocketData } from './types';
import { registerSocketHandlers } from './socketHandlers';
import { startRoomSweeper, startExitSweeper, startTimeoutSweeper, stopAllSweepers } from './gameService';
import { listPublicRooms, listRooms } from './rooms';
import { getSpectatorCount } from './spectators';

// === CORS (deploy F4) =======================================================
// Comma-separated origin list. Entries of the form `https://*.domain.tld` are
// treated as suffix wildcards — needed because Vercel preview deployments get
// per-PR subdomains that a single pinned origin would reject.
const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function isOriginAllowed(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin) return false;
  return corsOrigins.some((allowed) => {
    if (allowed.startsWith('https://*.')) {
      if (parsed.protocol !== 'https:' || parsed.port !== '') return false;
      const baseDomain = allowed.slice('https://*.'.length);
      return parsed.hostname.endsWith(`.${baseDomain}`) && parsed.hostname.length > baseDomain.length + 1;
    }
    return allowed === origin;
  });
}

const corsOriginFn = (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
  // Allow non-browser tools (no Origin header) plus anything on the list.
  if (!origin || isOriginAllowed(origin)) return callback(null, true);
  callback(null, false);
};

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(cors({ origin: corsOriginFn }));

const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
  cors: { origin: corsOriginFn, methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 64 * 1024, // M5: payloads beyond chat-sized input are abuse
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', rooms: listRooms().length });
});

app.get('/api/rooms/public', (_req, res) => {
  res.json(listPublicRooms(getSpectatorCount));
});

startRoomSweeper(io);
// R1 (audit H-3): forfeit mid-game grace exits once GRACE_MS passes — the
// sweeper needs io because expiry replays the full immediate exit path
// (broadcasts included).
startExitSweeper(io);
// TT-1 (audit M-5): synthetic pass/roll per-match so one AFK seat cannot
// freeze a room forever. Without this wiring the whole processTimeouts path
// (engine dispatch + event broadcast) was dead code.
startTimeoutSweeper(io);

// S1 (audit H1): all connection wiring lives in socketHandlers.ts — both so the
// exit/turn paths stay in one reviewable layer and so the handler layer can be
// integration-tested without booting this entrypoint (which listens on a port).
registerSocketHandlers(io);

const PORT = parseInt(process.env.PORT || '3001', 10);
httpServer.listen(PORT, () => {
  console.log(`[GameVille Server] Running on port ${PORT}`);
});

// M-1 + P1-14: idempotent graceful shutdown — stop sweepers and close io/HTTP
// connections with a bounded fallback timeout so active WebSockets never hang exit.
let shuttingDown = false;
const handleShutdown = (signal: NodeJS.Signals): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[GameVille Server] ${signal} received, shutting down`);
  stopAllSweepers();
  const forceTimer = setTimeout(() => process.exit(1), 5_000);
  forceTimer.unref();
  io.close(() => {
    httpServer.closeAllConnections?.();
    clearTimeout(forceTimer);
    process.exit(0);
  });
};
process.on('SIGTERM', handleShutdown);
process.on('SIGINT', handleShutdown);
