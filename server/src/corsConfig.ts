import { request as httpRequest, type IncomingHttpHeaders } from 'http';
import { request as httpsRequest } from 'https';
import type { RequestHandler } from 'express';

const VALID_HOST_RE = /^[a-z0-9.\-:\[\]]+$/i;

const REQUEST_HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
]);

const RESPONSE_SKIP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'x-powered-by',
]);

export function parseCorsOrigins(raw?: string): string[] {
  const source = raw && raw.trim().length > 0 ? raw : 'http://localhost:3000';
  return source
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function extractRequestHost(headers: IncomingHttpHeaders): string | undefined {
  const forwardedRaw = headers['x-forwarded-host'];
  const forwarded = Array.isArray(forwardedRaw) ? forwardedRaw[0] : forwardedRaw;
  const firstForwarded = forwarded?.split(',')[0]?.trim();

  if (firstForwarded) {
    return VALID_HOST_RE.test(firstForwarded) ? firstForwarded.toLowerCase() : undefined;
  }

  const hostRaw = headers.host;
  const host = (Array.isArray(hostRaw) ? hostRaw[0] : hostRaw)?.trim();
  if (!host || !VALID_HOST_RE.test(host)) return undefined;
  return host.toLowerCase();
}

export function isOriginAllowed(
  origin: string,
  allowedOrigins: readonly string[],
  requestHost?: string,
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
    if (allowed.startsWith('https://*.')) {
      if (parsed.protocol !== 'https:' || parsed.port !== '') return false;
      const baseDomain = allowed.slice('https://*.'.length);
      return (
        baseDomain.length > 0 &&
        parsed.hostname.endsWith(`.${baseDomain}`) &&
        parsed.hostname.length > baseDomain.length + 1
      );
    }
    return allowed === origin;
  });

  if (matchesList) return true;

  const normalizedReqHost = requestHost?.trim().toLowerCase();
  if (normalizedReqHost && VALID_HOST_RE.test(normalizedReqHost)) {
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
  return (
    pathname === '/health' ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/socket.io' ||
    pathname.startsWith('/socket.io/')
  );
}

export function createInternalProxyMiddleware(nextInternalUrl: string): RequestHandler {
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

    const forwardedHeaders: IncomingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined && !REQUEST_HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
        forwardedHeaders[key] = value;
      }
    }
    if (!forwardedHeaders['x-forwarded-host'] && req.headers.host) {
      forwardedHeaders['x-forwarded-host'] = req.headers.host;
    }
    if (!forwardedHeaders['x-forwarded-proto']) {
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
        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (value !== undefined && !RESPONSE_SKIP_HEADERS.has(key.toLowerCase())) {
            res.setHeader(key, value);
          }
        }
        res.status(proxyRes.statusCode ?? 502);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('Upstream request timeout'));
    });

    proxyReq.on('error', (err) => {
      console.error('[GameVille Proxy] Upstream error:', err.message);
      if (!res.headersSent) {
        res.status(502).type('text/plain').send('Bad Gateway');
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  };
}
