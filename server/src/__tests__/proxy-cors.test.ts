import { describe, it, expect, afterEach } from 'vitest';
import { createServer, request as httpRequest, type Server as HttpServer } from 'http';
import express from 'express';
import {
  parseCorsOrigins,
  extractRequestHost,
  extractRequestProto,
  isOriginAllowed,
  createInternalProxyMiddleware,
  checkUpstreamHealth,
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
  it('ignores x-forwarded-host by default (trustProxy=false) and uses host header', () => {
    expect(
      extractRequestHost({
        'x-forwarded-host': 'evil.example',
        host: '192.168.1.10:3000',
      }),
    ).toBe('192.168.1.10:3000');
  });

  it('prefers the first entry of x-forwarded-host over host when trustProxy=true', () => {
    expect(
      extractRequestHost(
        {
          'x-forwarded-host': 'Play.MyVPS.id, 10.0.0.1',
          host: '127.0.0.1:3000',
        },
        true,
      ),
    ).toBe('play.myvps.id');
  });

  it('falls back to host header when x-forwarded-host is absent', () => {
    expect(extractRequestHost({ host: '192.168.1.10:3000' })).toBe('192.168.1.10:3000');
  });

  it('rejects malformed host headers', () => {
    expect(extractRequestHost({ 'x-forwarded-host': 'evil.com/path' }, true)).toBeUndefined();
    expect(extractRequestHost({ host: 'user@evil.com' })).toBeUndefined();
    expect(extractRequestHost({ host: '   ' })).toBeUndefined();
  });
});

describe('extractRequestProto', () => {
  it('ignores x-forwarded-proto by default (trustProxy=false)', () => {
    expect(extractRequestProto({ 'x-forwarded-proto': 'https' })).toBeUndefined();
  });

  it('extracts first valid http/https protocol from x-forwarded-proto when trustProxy=true', () => {
    expect(extractRequestProto({ 'x-forwarded-proto': 'HTTPS, http' }, true)).toBe('https');
    expect(extractRequestProto({ 'x-forwarded-proto': 'http' }, true)).toBe('http');
    expect(extractRequestProto({ 'x-forwarded-proto': ['https'] }, true)).toBe('https');
  });

  it('returns undefined when absent or invalid', () => {
    expect(extractRequestProto({}, true)).toBeUndefined();
    expect(extractRequestProto({ 'x-forwarded-proto': 'javascript' }, true)).toBeUndefined();
    expect(extractRequestProto({ 'x-forwarded-proto': '   ' }, true)).toBeUndefined();
  });
});

describe('isOriginAllowed', () => {
  it('allows exact origins and single-label wildcard subdomains (including project-scoped prefix)', () => {
    const allowed = [
      'http://localhost:3000',
      'https://game-ville-neon-*.vercel.app',
      'https://*.example.org',
    ];
    expect(isOriginAllowed('http://localhost:3000', allowed)).toBe(true);
    expect(isOriginAllowed('https://game-ville-neon-pr1.vercel.app', allowed)).toBe(true);
    expect(isOriginAllowed('https://attacker.vercel.app', allowed)).toBe(false);
    expect(isOriginAllowed('https://game-ville-neon-a.b.vercel.app', allowed)).toBe(false);
    expect(isOriginAllowed('https://app.example.org', allowed)).toBe(true);
    expect(isOriginAllowed('https://nested.app.example.org', allowed)).toBe(false);
    expect(isOriginAllowed('https://example.org', allowed)).toBe(false);
    expect(isOriginAllowed('http://game-ville-neon-pr1.vercel.app', allowed)).toBe(false);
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

  it('enforces X-Forwarded-Proto scheme on requestHost shortcut when present', () => {
    const allowed = ['http://localhost:3000'];
    expect(isOriginAllowed('https://play.myvps.id', allowed, 'play.myvps.id', 'https')).toBe(true);
    expect(isOriginAllowed('http://play.myvps.id', allowed, 'play.myvps.id', 'https')).toBe(false);
    expect(isOriginAllowed('http://play.myvps.id', allowed, 'play.myvps.id', 'http')).toBe(true);
    expect(isOriginAllowed('https://play.myvps.id', allowed, 'play.myvps.id', 'http')).toBe(false);
    // Without X-Forwarded-Proto (bare LAN/IP), both http and https remain allowed on exact host match
    expect(isOriginAllowed('http://192.168.1.10:3000', allowed, '192.168.1.10:3000', undefined)).toBe(true);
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

  it('preserves and merges Vary tokens without overwriting existing headers', async () => {
    const upstream = createServer((_req, res) => {
      res.setHeader('Vary', 'RSC, Next-Router-State-Tree, origin');
      res.end('ok');
    });
    const upstreamPort = await listenOnRandomPort(upstream);

    const app = express();
    app.use((_req, res, next) => {
      res.setHeader('Vary', 'Origin');
      next();
    });
    app.use(createInternalProxyMiddleware(`http://127.0.0.1:${upstreamPort}`));
    const proxyPort = await listenOnRandomPort(createServer(app));

    const res = await fetch(`http://127.0.0.1:${proxyPort}/`);
    expect(res.status).toBe(200);
    const varyTokens = (res.headers.get('vary') ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase());
    expect(varyTokens).toEqual(['origin', 'rsc', 'next-router-state-tree']);
  });

  it('strips RFC 7230 Connection-listed and hop-by-hop headers and matches backend paths case-insensitively', async () => {
    let seenHeaders: Record<string, string | string[] | undefined> = {};
    const upstream = createServer((req, res) => {
      seenHeaders = { ...req.headers };
      res.setHeader('Connection', 'x-upstream-secret');
      res.setHeader('X-Upstream-Secret', 'should-be-stripped');
      res.setHeader('Proxy-Authenticate', 'Basic');
      res.setHeader('X-Keep-Me', 'yes');
      res.end('ok');
    });
    const upstreamPort = await listenOnRandomPort(upstream);

    const app = express();
    app.use(createInternalProxyMiddleware(`http://127.0.0.1:${upstreamPort}`));
    const proxyPort = await listenOnRandomPort(createServer(app));

    // Use Node http.request so the Connection header is sent verbatim (Fetch forbids Connection).
    const res = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined> }>(
      (resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port: proxyPort,
            path: '/page',
            method: 'GET',
            headers: {
              Connection: 'x-client-hop',
              'X-Client-Hop': 'drop-me',
              'Proxy-Authorization': 'Basic abc',
              'X-Forward-Me': 'keep',
            },
          },
          (incoming) => {
            incoming.resume();
            incoming.on('end', () =>
              resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      },
    );
    expect(res.status).toBe(200);
    expect(seenHeaders['x-client-hop']).toBeUndefined();
    expect(seenHeaders['proxy-authorization']).toBeUndefined();
    expect(seenHeaders['x-forward-me']).toBe('keep');
    expect(res.headers['x-upstream-secret']).toBeUndefined();
    expect(res.headers['proxy-authenticate']).toBeUndefined();
    expect(res.headers['x-keep-me']).toBe('yes');

    // Case-insensitive backend path guard (/API/foo must not be forwarded to upstream)
    const upperApiRes = await fetch(`http://127.0.0.1:${proxyPort}/API/rooms/public`);
    expect(upperApiRes.status).toBe(404);
  });

  it('survives upstream mid-stream disconnect without crashing the server', async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '100' });
      res.write('partial');
      setTimeout(() => {
        res.socket?.destroy();
      }, 15);
    });
    const upstreamPort = await listenOnRandomPort(upstream);

    const app = express();
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.use(createInternalProxyMiddleware(`http://127.0.0.1:${upstreamPort}`));
    const proxyPort = await listenOnRandomPort(createServer(app));

    await expect(
      fetch(`http://127.0.0.1:${proxyPort}/broken-stream`).then((r) => r.text()),
    ).rejects.toThrow();

    // Server remains healthy and responsive after mid-stream upstream abort
    const healthRes = await fetch(`http://127.0.0.1:${proxyPort}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok' });
  });

  it('overwrites client-forged X-Forwarded-* headers when trustProxy=false and preserves them when trustProxy=true', async () => {
    let seenHeaders: Record<string, string | string[] | undefined> = {};
    const upstream = createServer((req, res) => {
      seenHeaders = { ...req.headers };
      res.end('ok');
    });
    const upstreamPort = await listenOnRandomPort(upstream);

    const untrustedApp = express();
    untrustedApp.use(createInternalProxyMiddleware(`http://127.0.0.1:${upstreamPort}`, { trustProxy: false }));
    const untrustedPort = await listenOnRandomPort(createServer(untrustedApp));

    await fetch(`http://127.0.0.1:${untrustedPort}/test`, {
      headers: {
        'X-Forwarded-Host': 'evil.example',
        'X-Forwarded-Proto': 'https',
      },
    });
    expect(seenHeaders['x-forwarded-host']).toBe(`127.0.0.1:${untrustedPort}`);
    expect(seenHeaders['x-forwarded-proto']).toBe('http');

    const trustedApp = express();
    trustedApp.use(createInternalProxyMiddleware(`http://127.0.0.1:${upstreamPort}`, { trustProxy: true }));
    const trustedPort = await listenOnRandomPort(createServer(trustedApp));

    await fetch(`http://127.0.0.1:${trustedPort}/test`, {
      headers: {
        'X-Forwarded-Host': 'play.myvps.id',
        'X-Forwarded-Proto': 'https',
      },
    });
    expect(seenHeaders['x-forwarded-host']).toBe('play.myvps.id');
    expect(seenHeaders['x-forwarded-proto']).toBe('https');
  });

  it('checkUpstreamHealth returns true for healthy upstream and false for unreachable or 5xx upstream', async () => {
    const okUpstream = createServer((_req, res) => {
      res.statusCode = 200;
      res.end();
    });
    const okPort = await listenOnRandomPort(okUpstream);
    expect(await checkUpstreamHealth(`http://127.0.0.1:${okPort}`)).toBe(true);

    const failUpstream = createServer((_req, res) => {
      res.statusCode = 502;
      res.end();
    });
    const failPort = await listenOnRandomPort(failUpstream);
    expect(await checkUpstreamHealth(`http://127.0.0.1:${failPort}`)).toBe(false);

    const dead = createServer();
    const deadPort = await listenOnRandomPort(dead);
    await new Promise<void>((resolve) => dead.close(() => resolve()));
    servers.pop();
    expect(await checkUpstreamHealth(`http://127.0.0.1:${deadPort}`, 300)).toBe(false);
  });
});
