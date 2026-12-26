import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server as HttpServer } from 'http';
import express from 'express';
import {
  parseCorsOrigins,
  extractRequestHost,
  isOriginAllowed,
  createInternalProxyMiddleware,
} from '../corsConfig';

describe('parseCorsOrigins', () => {
  it('defaults to http://localhost:3000 when unset or blank', () => {
    expect(parseCorsOrigins(undefined)).toEqual(['http://localhost:3000']);
    expect(parseCorsOrigins('   ')).toEqual(['http://localhost:3000']);
  });

  it('parses comma-separated origins and trims whitespace', () => {
    expect(
      parseCorsOrigins(' https://gameville.vercel.app , https://*.vercel.app , '),
    ).toEqual(['https://gameville.vercel.app', 'https://*.vercel.app']);
  });
});

describe('extractRequestHost', () => {
  it('prefers the first entry of x-forwarded-host over host', () => {
    expect(
      extractRequestHost({
        'x-forwarded-host': 'Play.MyVPS.id, 10.0.0.1',
        host: '127.0.0.1:3000',
      }),
    ).toBe('play.myvps.id');
  });

  it('falls back to host header when x-forwarded-host is absent', () => {
    expect(extractRequestHost({ host: '192.168.1.10:3000' })).toBe('192.168.1.10:3000');
  });

  it('rejects malformed host headers', () => {
    expect(extractRequestHost({ 'x-forwarded-host': 'evil.com/path' })).toBeUndefined();
    expect(extractRequestHost({ host: 'user@evil.com' })).toBeUndefined();
    expect(extractRequestHost({ host: '   ' })).toBeUndefined();
  });
});

describe('isOriginAllowed', () => {
  it('allows exact origins and wildcard subdomains', () => {
    const allowed = ['http://localhost:3000', 'https://*.vercel.app'];
    expect(isOriginAllowed('http://localhost:3000', allowed)).toBe(true);
    expect(isOriginAllowed('https://gameville-pr1.vercel.app', allowed)).toBe(true);
    expect(isOriginAllowed('https://vercel.app', allowed)).toBe(false);
    expect(isOriginAllowed('http://gameville-pr1.vercel.app', allowed)).toBe(false);
    expect(isOriginAllowed('https://evil.com', allowed)).toBe(false);
  });

  it('allows same-host origin when requestHost is provided (all-in-one single-origin mode)', () => {
    const allowed = ['http://localhost:3000'];
    expect(isOriginAllowed('https://play.myvps.id', allowed, 'play.myvps.id')).toBe(true);
    expect(isOriginAllowed('https://play.myvps.id', allowed, 'PLAY.MYVPS.ID')).toBe(true);
    expect(isOriginAllowed('https://play.myvps.id', allowed, 'play.myvps.id:443')).toBe(true);
    expect(isOriginAllowed('http://play.myvps.id', allowed, 'play.myvps.id:80')).toBe(true);
    expect(isOriginAllowed('http://192.168.1.10:3000', allowed, '192.168.1.10:3000')).toBe(true);
    expect(isOriginAllowed('http://[::1]:3000', allowed, '[::1]:3000')).toBe(true);
  });

  it('rejects spoofed, mismatched, or malformed origins even when requestHost is set', () => {
    const allowed = ['http://localhost:3000'];
    expect(isOriginAllowed('https://evil.com', allowed, 'play.myvps.id')).toBe(false);
    expect(isOriginAllowed('https://play.myvps.id.evil.com', allowed, 'play.myvps.id')).toBe(false);
    expect(isOriginAllowed('http://play.myvps.id:8080', allowed, 'play.myvps.id:3000')).toBe(false);
    expect(isOriginAllowed('https://user@play.myvps.id', allowed, 'play.myvps.id')).toBe(false);
    expect(isOriginAllowed('https://play.myvps.id/', allowed, 'play.myvps.id')).toBe(false);
    expect(isOriginAllowed('ftp://play.myvps.id', allowed, 'play.myvps.id')).toBe(false);
    expect(isOriginAllowed('https://play.myvps.id', allowed, '')).toBe(false);
    expect(isOriginAllowed('not-a-url', allowed, 'play.myvps.id')).toBe(false);
  });
});

describe('createInternalProxyMiddleware', () => {
  const servers: HttpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    }
  });

  async function listenOnRandomPort(server: HttpServer): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected numeric port');
    return addr.port;
  }

  it('forwards non-API routes to upstream Next.js and strips x-powered-by', async () => {
    const upstream = createServer((req, res) => {
      res.setHeader('X-Powered-By', 'Next.js');
      res.setHeader('X-Upstream-Echo', req.url ?? '');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(`next:${req.method}:${req.url}`);
    });
    const upstreamPort = await listenOnRandomPort(upstream);

    const app = express();
    app.disable('x-powered-by');
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.use(createInternalProxyMiddleware(`http://127.0.0.1:${upstreamPort}`));
    const proxyPort = await listenOnRandomPort(createServer(app));

    const uiRes = await fetch(`http://127.0.0.1:${proxyPort}/room/123456?spectate=1`);
    expect(uiRes.status).toBe(200);
    expect(await uiRes.text()).toBe('next:GET:/room/123456?spectate=1');
    expect(uiRes.headers.get('x-upstream-echo')).toBe('/room/123456?spectate=1');
    expect(uiRes.headers.get('x-powered-by')).toBeNull();

    // Backend-owned routes are never forwarded to upstream
    const healthRes = await fetch(`http://127.0.0.1:${proxyPort}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok' });

    const missingApiRes = await fetch(`http://127.0.0.1:${proxyPort}/api/unknown`);
    expect(missingApiRes.status).toBe(404);
  });

  it('returns safe 502 Bad Gateway when upstream is unreachable', async () => {
    // Allocate then immediately close a port so nothing is listening there
    const closed = createServer();
    const deadPort = await listenOnRandomPort(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    servers.pop();

    const app = express();
    app.use(createInternalProxyMiddleware(`http://127.0.0.1:${deadPort}`));
    const proxyPort = await listenOnRandomPort(createServer(app));

    const res = await fetch(`http://127.0.0.1:${proxyPort}/`);
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).toBe('Bad Gateway');
    expect(body).not.toContain(String(deadPort));
  });
});
