import type { MiddlewareHandler } from 'hono';
import { timingSafeEqualsUtf8 } from '../../core/security/crypto.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyAllowedOrigin(
  originHeader: string | undefined,
  refererHeader: string | undefined,
  opts: {
    panelDomain: string;
    isProduction: boolean;
    extraAllowedOrigins?: string[];
    requestHost?: string;
    requestUrl?: string;
  },
): boolean {
  const allowedOrigins = new Set([
    `https://${opts.panelDomain}`,
    ...(opts.extraAllowedOrigins ?? []),
  ]);

  // If panelDomain is unset/placeholder, accept same-origin HTTPS edge host (e.g. *.workers.dev / *.pages.dev)
  const genericDomain =
    !opts.panelDomain ||
    opts.panelDomain === 'localhost' ||
    opts.panelDomain === 'panel.example.com' ||
    opts.panelDomain === 'example.com';
  const cleanHost = opts.requestHost?.trim().toLowerCase() ?? '';
  if (genericDomain && cleanHost) {
    allowedOrigins.add(`https://${cleanHost}`);
    if (cleanHost.startsWith('localhost:') || cleanHost.startsWith('127.0.0.1:')) {
      allowedOrigins.add(`http://${cleanHost}`);
    }
  }

  let candidateOrigin = originHeader;
  if (!candidateOrigin && refererHeader) {
    try {
      candidateOrigin = new URL(refererHeader).origin;
    } catch {
      candidateOrigin = undefined;
    }
  }

  const isLoopbackReq =
    cleanHost.startsWith('localhost') ||
    cleanHost.startsWith('127.0.0.1') ||
    Boolean(opts.requestUrl?.startsWith('http://localhost')) ||
    Boolean(opts.requestUrl?.startsWith('http://127.0.0.1'));

  if (opts.isProduction && !isLoopbackReq) {
    return Boolean(candidateOrigin && allowedOrigins.has(candidateOrigin));
  }

  if (!candidateOrigin) return true;
  return (
    allowedOrigins.has(candidateOrigin) ||
    candidateOrigin.startsWith('http://localhost') ||
    candidateOrigin.startsWith('http://127.0.0.1')
  );
}

export function createAdminCsrfMiddleware(opts: {
  panelDomain: string;
  isProduction: boolean;
  requireSessionCsrf?: boolean;
}): MiddlewareHandler<{
  Variables: {
    admin?: { id: number; username: string; csrfToken: string; totpEnabled: boolean };
  };
}> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (MUTATING_METHODS.has(method)) {
      const xrw = c.req.header('x-requested-with');
      if (xrw !== 'fetch') {
        return c.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403);
      }
      if (
        !verifyAllowedOrigin(c.req.header('origin'), c.req.header('referer'), {
          ...opts,
          requestHost: c.req.header('host'),
          requestUrl: c.req.url,
        })
      ) {
        return c.json({ error: { code: 'INVALID_ORIGIN', message: 'Invalid origin' } }, 403);
      }

      if (opts.requireSessionCsrf !== false) {
        const admin = c.get('admin');
        const csrfHeader = c.req.header('x-csrf-token') ?? '';
        if (!admin || !csrfHeader || !timingSafeEqualsUtf8(csrfHeader, admin.csrfToken)) {
          return c.json({ error: { code: 'INVALID_CSRF', message: 'Invalid CSRF token' } }, 403);
        }
      }
    }

    await next();
  };
}
