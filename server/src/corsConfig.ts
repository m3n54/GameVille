import { request as httpRequest, type IncomingHttpHeaders } from 'http';
import { request as httpsRequest } from 'https';
import type { RequestHandler } from 'express';

const VALID_HOST_RE = /^[a-z0-9.\-:\[\]]+$/i;

// RFC 7230 §6.1 hop-by-hop headers (plus non-standard proxy-connection)
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function collectConnectionHeaderTokens(connectionHeader: string | string[] | undefined): Set<string> {
  const tokens = new Set<string>();
  if (!connectionHeader) return tokens;
  const entries = Array.isArray(connectionHeader) ? connectionHeader : [connectionHeader];
  for (const entry of entries) {
    for (const part of entry.split(',')) {
      const token = part.trim().toLowerCase();
      if (token) tokens.add(token);
    }
  }
  return tokens;
}

function mergeVaryHeaders(
  existing: number | string | string[] | undefined,
  incoming: string | string[],
): string {
  const seen = new Set<string>();
  const merged: string[] = [];

  const pushValues = (raw: number | string | string[] | undefined): void => {
    if (raw === undefined) return;
    const list = Array.isArray(raw) ? raw : [String(raw)];
    for (const item of list) {
      for (const part of item.split(',')) {
        const token = part.trim();
        if (!token) continue;
        const lower = token.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          merged.push(token);
        }
      }
    }
  };

  pushValues(existing);
  pushValues(incoming);
  return merged.join(', ');
}

export function parseCorsOrigins(raw?: string): string[] {
  const source = raw && raw.trim().length > 0 ? raw : 'http://localhost:3000';
  return source
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function extractRequestHost(
  headers: IncomingHttpHeaders,
  trustProxy = false,
): string | undefined {
  if (trustProxy) {
    const forwardedRaw = headers['x-forwarded-host'];
    const forwarded = Array.isArray(forwardedRaw) ? forwardedRaw[0] : forwardedRaw;
    const firstForwarded = forwarded?.split(',')[0]?.trim();

    if (firstForwarded) {
      return VALID_HOST_RE.test(firstForwarded) ? firstForwarded.toLowerCase() : undefined;
    }
  }

  const hostRaw = headers.host;
  const host = (Array.isArray(hostRaw) ? hostRaw[0] : hostRaw)?.trim();
  if (!host || !VALID_HOST_RE.test(host)) return undefined;
  return host.toLowerCase();
}

export function extractRequestProto(
  headers: IncomingHttpHeaders,
  trustProxy = false,
): 'http' | 'https' | undefined {
  if (!trustProxy) return undefined;
  const raw = headers['x-forwarded-proto'];
  const firstHeader = Array.isArray(raw) ? raw[0] : raw;
  const proto = firstHeader?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'http' || proto === 'https') return proto;
  return undefined;
}

function matchesWildcardOrigin(parsed: URL, allowed: string): boolean {
  if (!allowed.startsWith('https://')) return false;
  const patternHost = allowed.slice('https://'.length);
  const starIdx = patternHost.indexOf('*');
  if (starIdx === -1 || patternHost.indexOf('*', starIdx + 1) !== -1) return false;
  if (parsed.protocol !== 'https:' || parsed.port !== '') return false;

  const prefix = patternHost.slice(0, starIdx).toLowerCase();
  const suffix = patternHost.slice(starIdx + 1).toLowerCase();
  // Require the wildcard to appear within the leftmost single DNS label
  // (e.g., `https://*.domain.tld` or `https://game-ville-neon-*.vercel.app`).
  if (!suffix.startsWith('.') || suffix.length < 3 || prefix.includes('.')) return false;

  const host = parsed.hostname.toLowerCase();
  if (!host.startsWith(prefix) || !host.endsWith(suffix)) return false;
  const matched = host.slice(prefix.length, host.length - suffix.length);
  return matched.length > 0 && !matched.includes('.');
}

export function isOriginAllowed(
  origin: string,
  allowedOrigins: readonly string[],
  requestHost?: string,
  requestProto?: 'http' | 'https',
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin) return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const matchesList = allowedOrigins.some((allowed) => {
    if (allowed.includes('*')) {
      return matchesWildcardOrigin(parsed, allowed);
    }
    return allowed === origin;
  });

  if (matchesList) return true;

  const normalizedReqHost = requestHost?.trim().toLowerCase();
  if (normalizedReqHost && VALID_HOST_RE.test(normalizedReqHost)) {
    if (requestProto && parsed.protocol !== `${requestProto}:`) {
      return false;
    }
    const parsedHost = parsed.host.toLowerCase();
    if (parsedHost === normalizedReqHost) return true;
    // Handle reverse proxies that explicitly include default ports (:80 / :443).
    if (parsed.port === '') {
      const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
      if (`${parsed.hostname.toLowerCase()}:${defaultPort}` === normalizedReqHost) {
        return true;
      }
    }
  }

  return false;
}

function isBackendOwnedPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return (
    lower === '/health' ||
    lower === '/api' ||
    lower.startsWith('/api/') ||
    lower === '/socket.io' ||
    lower.startsWith('/socket.io/')
  );
}

export interface InternalProxyOptions {
  trustProxy?: boolean;
}

export function checkUpstreamHealth(nextInternalUrl: string, timeoutMs = 1500): Promise<boolean> {
  let upstream: URL;
  try {
    upstream = new URL(nextInternalUrl);
  } catch {
    return Promise.resolve(false);
  }
  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    return Promise.resolve(false);
  }
  const doRequest = upstream.protocol === 'https:' ? httpsRequest : httpRequest;
  const port = upstream.port
    ? parseInt(upstream.port, 10)
    : upstream.protocol === 'https:'
      ? 443
      : 80;
  const path = upstream.pathname && upstream.pathname !== '/' ? upstream.pathname : '/';

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const req = doRequest(
      {
        hostname: upstream.hostname,
        port,
        method: 'HEAD',
        path,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        const code = res.statusCode ?? 500;
        finish(code >= 200 && code < 500);
      },
    );
    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => finish(false));
    req.end();
  });
}

export function createInternalProxyMiddleware(
  nextInternalUrl: string,
  options: InternalProxyOptions = {},
): RequestHandler {
  const trustProxy = options.trustProxy === true;
  const upstream = new URL(nextInternalUrl);
  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    throw new Error(`Unsupported NEXT_INTERNAL_URL protocol: ${upstream.protocol}`);
  }
  const doRequest = upstream.protocol === 'https:' ? httpsRequest : httpRequest;
  const basePath = upstream.pathname.replace(/\/+$/, '');
  const port = upstream.port
    ? parseInt(upstream.port, 10)
    : upstream.protocol === 'https:'
      ? 443
      : 80;

  return (req, res, next) => {
    if (isBackendOwnedPath(req.path)) {
      return next();
    }

    const reqConnTokens = collectConnectionHeaderTokens(req.headers.connection);
    const forwardedHeaders: IncomingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const lowerKey = key.toLowerCase();
      if (
        value !== undefined &&
        !HOP_BY_HOP_HEADERS.has(lowerKey) &&
        !reqConnTokens.has(lowerKey)
      ) {
        forwardedHeaders[key] = value;
      }
    }
    if (trustProxy) {
      if (!forwardedHeaders['x-forwarded-host'] && req.headers.host) {
        forwardedHeaders['x-forwarded-host'] = req.headers.host;
      }
      if (!forwardedHeaders['x-forwarded-proto']) {
        forwardedHeaders['x-forwarded-proto'] = req.protocol;
      }
    } else {
      // P0-4: never forward untrusted client-supplied X-Forwarded-* headers to Next.js
      delete forwardedHeaders['x-forwarded-host'];
      delete forwardedHeaders['x-forwarded-proto'];
      if (req.headers.host) {
        forwardedHeaders['x-forwarded-host'] = req.headers.host;
      }
      forwardedHeaders['x-forwarded-proto'] = req.protocol;
    }
    forwardedHeaders.host = upstream.host;

    const proxyReq = doRequest(
      {
        hostname: upstream.hostname,
        port,
        method: req.method,
        path: `${basePath}${req.originalUrl}`,
        headers: forwardedHeaders,
        timeout: 30_000,
      },
      (proxyRes) => {
        const resConnTokens = collectConnectionHeaderTokens(proxyRes.headers.connection);
        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (value === undefined) continue;
          const lowerKey = key.toLowerCase();
          if (
            HOP_BY_HOP_HEADERS.has(lowerKey) ||
            resConnTokens.has(lowerKey) ||
            lowerKey === 'x-powered-by'
          ) {
            continue;
          }
          if (lowerKey === 'vary') {
            const mergedVary = mergeVaryHeaders(res.getHeader('vary'), value);
            if (mergedVary) res.setHeader('Vary', mergedVary);
            continue;
          }
          res.setHeader(key, value);
        }

        proxyRes.on('error', (err) => {
          console.error('[GameVille Proxy] Upstream response stream error:', err.message);
          if (!res.headersSent && !res.destroyed) {
            res.status(502).type('text/plain').send('Bad Gateway');
          } else if (!res.writableEnded && !res.destroyed) {
            res.destroy();
          }
        });

        proxyRes.on('close', () => {
          if (!proxyRes.complete && !res.writableEnded && !res.destroyed) {
            res.destroy();
          }
        });

        res.status(proxyRes.statusCode ?? 502);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('Upstream request timeout'));
    });

    proxyReq.on('error', (err) => {
      console.error('[GameVille Proxy] Upstream error:', err.message);
      if (!res.headersSent && !res.destroyed) {
        res.status(502).type('text/plain').send('Bad Gateway');
      } else if (!res.writableEnded && !res.destroyed) {
        res.destroy();
      }
    });

    req.on('error', () => {
      proxyReq.destroy();
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  };
}
