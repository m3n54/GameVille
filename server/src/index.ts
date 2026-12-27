import express from 'express';
import { createServer } from 'http';
import { isIP } from 'net';
import { Server } from 'socket.io';
import cors, { type CorsOptionsDelegate } from 'cors';
import type { ClientToServerEvents, ServerToClientEvents, SocketData } from './types';
import { registerSocketHandlers } from './socketHandlers';
import {
  allowEvent,
  startRoomSweeper,
  startExitSweeper,
  startTimeoutSweeper,
  startRateBucketSweeper,
  stopAllSweepers,
} from './gameService';
import { listPublicRooms, listRooms } from './rooms';
import { getSpectatorCount } from './spectators';
import {
  parseCorsOrigins,
  extractRequestHost,
  extractRequestProto,
  isOriginAllowed,
  createInternalProxyMiddleware,
  checkUpstreamHealth,
} from './corsConfig';

// === CORS & Optional Single-Container Internal Proxy ========================
// Comma-separated origin list. Single-label wildcard entries such as
// `https://game-ville-neon-*.vercel.app` are supported by `isOriginAllowed`.
// When NEXT_INTERNAL_URL is set (all-in-one Docker mode), single-origin requests
// matching Host (or X-Forwarded-Host/+Proto ONLY when TRUST_PROXY=true) are also
// allowed so VPS IPs, custom domains, and Cloudflare Tunnels work out-of-the-box
// without loosening cross-origin CORS or trusting forged forwarded headers.
const NEXT_INTERNAL_URL = process.env.NEXT_INTERNAL_URL?.trim() || '';
const TRUST_PROXY = process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1';
const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGIN);

const corsOptionsDelegate: CorsOptionsDelegate = (req, callback) => {
  const origin = req.headers.origin;
  const reqHost = NEXT_INTERNAL_URL ? extractRequestHost(req.headers, TRUST_PROXY) : undefined;
  const reqProto = NEXT_INTERNAL_URL ? extractRequestProto(req.headers, TRUST_PROXY) : undefined;
  const allowed = !origin || isOriginAllowed(origin, corsOrigins, reqHost, reqProto);
  callback(null, { origin: allowed, methods: ['GET', 'POST'] });
};

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', TRUST_PROXY ? 1 : false);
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
    const reqHost = NEXT_INTERNAL_URL ? extractRequestHost(req.headers, TRUST_PROXY) : undefined;
    const reqProto = NEXT_INTERNAL_URL ? extractRequestProto(req.headers, TRUST_PROXY) : undefined;
    if (!origin || isOriginAllowed(origin, corsOrigins, reqHost, reqProto)) {
      return callback(null, true);
    }
    callback('Origin not allowed', false);
  },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 64 * 1024, // M5: payloads beyond chat-sized input are abuse
});

app.get('/health', async (_req, res) => {
  const rooms = listRooms().length;
  if (NEXT_INTERNAL_URL) {
    const upstreamOk = await checkUpstreamHealth(NEXT_INTERNAL_URL);
    if (!upstreamOk) {
      res.status(503).json({ status: 'degraded', rooms, upstream: 'unreachable' });
      return;
    }
    res.json({ status: 'ok', rooms, upstream: 'ok' });
    return;
  }
  res.json({ status: 'ok', rooms });
});

export function parseServerPort(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === '' ? '3001' : raw.trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid PORT "${raw}": must be an integer between 1 and 65535`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT "${raw}": must be an integer between 1 and 65535`);
  }
  return parsed;
}

function extractHttpClientIp(req: express.Request, trustProxy: boolean): string {
  if (trustProxy) {
    const cfRaw = req.headers['cf-connecting-ip'];
    const cfHeader = Array.isArray(cfRaw) ? cfRaw[0] : cfRaw;
    const cfCandidate = cfHeader?.trim();
    if (cfCandidate && isIP(cfCandidate) !== 0) {
      return cfCandidate;
    }
    const xffRaw = req.headers['x-forwarded-for'];
    const xffHeader = Array.isArray(xffRaw) ? xffRaw[0] : xffRaw;
    if (xffHeader) {
      for (const part of xffHeader.split(',')) {
        const candidate = part.trim();
        if (candidate && isIP(candidate) !== 0) {
          return candidate;
        }
      }
    }
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export interface PublicRoomsHandlerOptions {
  listRoomsFn?: () => ReturnType<typeof listPublicRooms>;
  cacheTtlMs?: number;
  maxRequests?: number;
  windowMs?: number;
  trustProxy?: boolean;
  nowFn?: () => number;
}

export function createPublicRoomsHandler(opts: PublicRoomsHandlerOptions = {}): express.RequestHandler {
  const listRoomsFn = opts.listRoomsFn ?? (() => listPublicRooms(getSpectatorCount));
  const cacheTtlMs = opts.cacheTtlMs ?? 250;
  const maxRequests = opts.maxRequests ?? 60;
  const windowMs = opts.windowMs ?? 60_000;
  const trustProxy = opts.trustProxy ?? TRUST_PROXY;
  const nowFn = opts.nowFn ?? Date.now;

  let cachedJson: string | null = null;
  let cachedAt = 0;

  return (req, res) => {
    const ip = extractHttpClientIp(req, trustProxy);
    if (!allowEvent(`http:public-rooms:${ip}`, maxRequests, windowMs)) {
      res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi nanti.' });
      return;
    }
    const now = nowFn();
    if (cachedJson === null || now - cachedAt >= cacheTtlMs) {
      cachedJson = JSON.stringify(listRoomsFn());
      cachedAt = now;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(cachedJson);
  };
}

app.get('/api/rooms/public', createPublicRoomsHandler());

if (NEXT_INTERNAL_URL) {
  app.use(createInternalProxyMiddleware(NEXT_INTERNAL_URL, { trustProxy: TRUST_PROXY }));
}

// P2-15: catch-all Express error middleware — never leak stack traces or internal details.
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('[HTTP Error]', err);
  if (res.headersSent) {
    next(err);
    return;
  }
  res.status(500).json({ error: 'Terjadi kesalahan internal' });
});

if (!process.env.VITEST) {
  process.on('uncaughtException', (err) => {
    console.error('[GameVille Server] Uncaught exception:', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[GameVille Server] Unhandled rejection:', reason);
  });

  const PORT = parseServerPort(process.env.PORT);

  startRoomSweeper(io);
  // R1 (audit H-3): forfeit mid-game grace exits once GRACE_MS passes — the
  // sweeper needs io because expiry replays the full immediate exit path
  // (broadcasts included).
  startExitSweeper(io);
  // TT-1 (audit M-5): synthetic pass/roll per-match so one AFK seat cannot
  // freeze a room forever. Without this wiring the whole processTimeouts path
  // (engine dispatch + event broadcast) was dead code.
  startTimeoutSweeper(io);
  // P1-5: managed rate-bucket expiry sweeper (stopped in stopAllSweepers).
  startRateBucketSweeper();

  // S1 (audit H1): all connection wiring lives in socketHandlers.ts — both so the
  // exit/turn paths stay in one reviewable layer and so the handler layer can be
  // integration-tested without booting this entrypoint (which listens on a port).
  registerSocketHandlers(io);

  httpServer.listen(PORT, () => {
    console.log(`[GameVille Server] Running on port ${PORT}`);
  });

  // M-1 + P1-14 + P0-5: idempotent graceful shutdown — stop sweepers, close idle
  // HTTP keep-alive connections immediately so io.close() can finish cleanly, and
  // fall back to closeAllConnections() if active streams exceed the drain budget.
  let shuttingDown = false;
  const handleShutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[GameVille Server] ${signal} received, shutting down`);
    stopAllSweepers();
    const forceTimer = setTimeout(() => {
      httpServer.closeAllConnections?.();
      process.exit(1);
    }, 5_000);
    forceTimer.unref();
    io.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    httpServer.closeIdleConnections?.();
  };
  process.on('SIGTERM', handleShutdown);
  process.on('SIGINT', handleShutdown);
}
