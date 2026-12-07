import { ADMIN_STYLE_HASHES, MINIAPP_STYLE_HASHES } from './api/generated-csp.js';
import { SubFlowCoreDO } from './do/subflow-core.do.js';

export { SubFlowCoreDO };

function getCoreStub(env: Env): DurableObjectStub<SubFlowCoreDO> {
  const id = env.SUBFLOW_CORE.idFromName('primary');
  return env.SUBFLOW_CORE.get(id);
}

function isImmutableFrontendAssetPath(pathname: string): boolean {
  if (pathname.endsWith('.map')) return false;
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/panel/assets/') ||
    pathname === '/favicon.ico' ||
    pathname === '/favicon.svg'
  );
}

async function tryServeEdgeImmutableAsset(request: Request, env: Env): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return null;
  }
  if (!env.ASSETS) return null;

  const url = new URL(request.url);
  if (!isImmutableFrontendAssetPath(url.pathname)) {
    return null;
  }

  const reqHost = request.headers.get('host')?.trim().toLowerCase().replace(/:\d+$/, '') ?? '';
  const rawPanel = (env as unknown as Record<string, string | undefined>).PANEL_DOMAIN ?? '';
  const rawMini = (env as unknown as Record<string, string | undefined>).MINIAPP_DOMAIN ?? '';
  const panelHost = rawPanel.trim().toLowerCase().replace(/:\d+$/, '');
  const miniHost = rawMini.trim().toLowerCase().replace(/:\d+$/, '');

  const isAdminPanel =
    url.pathname.startsWith('/panel/') ||
    (Boolean(panelHost) && Boolean(miniHost) && panelHost !== miniHost && reqHost === panelHost);

  const subPath = url.pathname.startsWith('/panel/')
    ? url.pathname.slice('/panel'.length)
    : url.pathname;

  const assetUrl = new URL(`/${isAdminPanel ? 'admin' : 'miniapp'}${subPath}`, url.origin);
  const res = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
  if (!res.ok) return null;

  const headers = new Headers(res.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  if (isAdminPanel) {
    headers.set('X-Frame-Options', 'DENY');
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    headers.set(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self'; style-src 'self' ${ADMIN_STYLE_HASHES.join(' ')}; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none';`,
    );
  } else {
    headers.set(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' ${MINIAPP_STYLE_HASHES.join(' ')}; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org;`,
    );
  }

  return new Response(request.method === 'HEAD' ? null : res.body, {
    status: res.status,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith('.map')) {
      return new Response(null, { status: 404 });
    }

    const edgeAsset = await tryServeEdgeImmutableAsset(request, env);
    if (edgeAsset) {
      return edgeAsset;
    }

    const stub = getCoreStub(env);
    return stub.fetch(request);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const stub = getCoreStub(env);
    ctx.waitUntil(stub.runScheduledCron(controller.cron));
  },
} satisfies ExportedHandler<Env>;
