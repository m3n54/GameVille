import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors, { type CorsOptionsDelegate } from 'cors';
import type { ClientToServerEvents, ServerToClientEvents, SocketData } from './types';
import { registerSocketHandlers } from './socketHandlers';
import { startRoomSweeper, startExitSweeper, startTimeoutSweeper, stopAllSweepers } from './gameService';
import { listPublicRooms, listRooms } from './rooms';
import { getSpectatorCount } from './spectators';
import {
  parseCorsOrigins,
  extractRequestHost,
  extractRequestProto,
  isOriginAllowed,
  createInternalProxyMiddleware,
} from './corsConfig';

// === CORS & Optional Single-Container Internal Proxy ========================
// Comma-separated origin list. Entries of the form `https://*.domain.tld` are
// treated as suffix wildcards (needed for Vercel preview deployments).
// When NEXT_INTERNAL_URL is set (all-in-one Docker mode), single-origin requests
// matching Host / X-Forwarded-Host (+ X-Forwarded-Proto when present) are also
// allowed so VPS IPs, custom domains, and Cloudflare Tunnels work out-of-the-box
// without loosening cross-origin CORS.
const NEXT_INTERNAL_URL = process.env.NEXT_INTERNAL_URL?.trim() || '';
const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGIN);

const corsOptionsDelegate: CorsOptionsDelegate = (req, callback) => {
  const origin = req.headers.origin;
  const reqHost = NEXT_INTERNAL_URL ? extractRequestHost(req.headers) : undefined;
  const reqProto = NEXT_INTERNAL_URL ? extractRequestProto(req.headers) : undefined;
  const allowed = !origin || isOriginAllowed(origin, corsOrigins, reqHost, reqProto);
  callback(null, { origin: allowed, methods: ['GET', 'POST'] });
};

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
if (NEXT_INTERNAL_URL) {
  // Scope Express CORS to backend-owned routes so Next.js OPTIONS requests pass through untouched.
  app.use('/health', cors(corsOptionsDelegate));
  app.use('/api', cors(corsOptionsDelegate));
} else {
  app.use(cors(corsOptionsDelegate));
}

const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
  cors: corsOptionsDelegate,
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    const reqHost = NEXT_INTERNAL_URL ? extractRequestHost(req.headers) : undefined;
    const reqProto = NEXT_INTERNAL_URL ? extractRequestProto(req.headers) : undefined;
    if (!origin || isOriginAllowed(origin, corsOrigins, reqHost, reqProto)) {
      return callback(null, true);
    }
    callback('Origin not allowed', false);
  },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 64 * 1024, // M5: payloads beyond chat-sized input are abuse
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', rooms: listRooms().length });
});

app.get('/api/rooms/public', (_req, res) => {
  res.json(listPublicRooms(getSpectatorCount));
});

if (NEXT_INTERNAL_URL) {
  app.use(createInternalProxyMiddleware(NEXT_INTERNAL_URL));
}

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
