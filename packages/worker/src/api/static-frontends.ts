import type { Context } from 'hono';
import { ADMIN_STYLE_HASHES, MINIAPP_STYLE_HASHES } from './generated-csp.js';

export interface StaticFrontendOptions {
  mode: 'auto' | 'true' | 'false';
  miniappDomain?: string;
  panelDomain: string;
  assetsFetcher?: Fetcher;
}

function buildMiniappCsp(): string {
  const styleHashes = MINIAPP_STYLE_HASHES.join(' ');
  return [
    "default-src 'self'",
    "script-src 'self' https://telegram.org",
    `style-src 'self' ${styleHashes}`.trim(),
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
  ].join('; ') + ';';
}

function buildAdminCsp(): string {
  const styleHashes = ADMIN_STYLE_HASHES.join(' ');
  return [
    "default-src 'self'",
    "script-src 'self'",
    `style-src 'self' ${styleHashes}`.trim(),
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ') + ';';
}

function normalizeHost(rawHost: string | undefined): string {
  if (!rawHost) return '';
  return rawHost.trim().toLowerCase().replace(/:\d+$/, '');
}

function resolveTargetApp(
  c: Context,
  opts: StaticFrontendOptions,
): { app: 'admin' | 'miniapp'; subPath: string; redirectTo?: string } | null {
  const urlPath = c.req.path;
  if (urlPath.startsWith('/api/') || urlPath.startsWith('/wh/') || urlPath.startsWith('/internal/') || urlPath === '/setup' || urlPath.startsWith('/setup/')) {
    return null;
  }
  if (urlPath.endsWith('.map')) {
    return null;
  }

  const reqHost = normalizeHost(c.req.header('host'));
  const panelHost = normalizeHost(opts.panelDomain);
  const miniHost = normalizeHost(opts.miniappDomain);

  // Explicit /panel prefix always routes to Admin panel (for single-domain *.workers.dev hosting)
  if (urlPath === '/panel') {
    return { app: 'admin', subPath: '/index.html', redirectTo: '/panel/' };
  }
  if (urlPath.startsWith('/panel/')) {
    const rest = urlPath.slice('/panel'.length) || '/';
    return { app: 'admin', subPath: rest === '/' ? '/index.html' : rest };
  }

  if (panelHost && miniHost && panelHost !== miniHost && reqHost === panelHost) {
    return { app: 'admin', subPath: urlPath === '/' ? '/index.html' : urlPath };
  }

  return { app: 'miniapp', subPath: urlPath === '/' ? '/index.html' : urlPath };
}

function applyFrontendHeaders(
  headers: Headers,
  appKind: 'admin' | 'miniapp',
  subPath: string,
  isHtml: boolean,
): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');

  if (appKind === 'admin') {
    headers.set('X-Frame-Options', 'DENY');
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    headers.set('Content-Security-Policy', buildAdminCsp());
  } else {
    headers.set('Content-Security-Policy', buildMiniappCsp());
  }

  if (isHtml || subPath === '/index.html') {
    headers.set('Cache-Control', 'no-store, private');
  } else if (subPath.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    headers.set('Cache-Control', 'no-store, private');
  }
}

export function createStaticFrontendHandler(
  opts: StaticFrontendOptions,
): (c: Context) => Promise<Response | null> {
  if (opts.mode === 'false') {
    return async () => null;
  }

  return async (c: Context): Promise<Response | null> => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      return null;
    }

    const fetcher = opts.assetsFetcher ?? (c.env as { ASSETS?: Fetcher } | undefined)?.ASSETS;
    if (!fetcher) {
      return null;
    }

    const resolved = resolveTargetApp(c, opts);
    if (!resolved) {
      return null;
    }

    if (resolved.redirectTo) {
      return c.redirect(resolved.redirectTo, 302);
    }

    const normalizedSubPath = resolved.subPath.startsWith('/')
      ? resolved.subPath
      : `/${resolved.subPath}`;
    if (normalizedSubPath.includes('..') || normalizedSubPath.includes('\0')) {
      return c.body(null, 403);
    }

    const hasExtension = /\/[^/]+\.[a-zA-Z0-9]+$/.test(normalizedSubPath);
    const assetPath = `/${resolved.app}${normalizedSubPath}`;
    const targetUrl = new URL(assetPath, c.req.url);

    let assetRes = await fetcher.fetch(new Request(targetUrl.toString(), { method: c.req.method }));

    // SPA fallback ONLY for extensionless paths (avoid serving index.html for missing JS/CSS)
    let servedHtml = normalizedSubPath.endsWith('.html');
    if (assetRes.status === 404 && !hasExtension) {
      const indexUrl = new URL(`/${resolved.app}/index.html`, c.req.url);
      assetRes = await fetcher.fetch(new Request(indexUrl.toString(), { method: c.req.method }));
      servedHtml = true;
    }

    if (assetRes.status === 404 || !assetRes.ok) {
      return c.body(null, assetRes.status === 304 ? 304 : 404);
    }

    const headers = new Headers(assetRes.headers);
    const contentType = headers.get('Content-Type') ?? '';
    const isHtml = servedHtml || contentType.includes('text/html');
    applyFrontendHeaders(headers, resolved.app, normalizedSubPath, isHtml);

    return new Response(c.req.method === 'HEAD' ? null : assetRes.body, {
      status: assetRes.status,
      headers,
    });
  };
}
