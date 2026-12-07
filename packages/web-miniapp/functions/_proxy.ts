export interface WorkerFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface PagesBackendEnv {
  BACKEND?: WorkerFetcher;
  BACKEND_ORIGIN?: string;
}

export interface PagesEventContext {
  request: Request;
  env: PagesBackendEnv;
}

export async function proxyToBackend(context: PagesEventContext): Promise<Response> {
  if (context.env.BACKEND) {
    return context.env.BACKEND.fetch(context.request);
  }
  const origin = context.env.BACKEND_ORIGIN?.trim().replace(/\/+$/, '');
  if (origin) {
    const incoming = new URL(context.request.url);
    const target = `${origin}${incoming.pathname}${incoming.search}`;
    const headers = new Headers(context.request.headers);
    const cfIp = context.request.headers.get('cf-connecting-ip');
    if (cfIp) headers.set('x-real-ip', cfIp);
    headers.set('x-forwarded-host', incoming.host);
    headers.set('x-forwarded-proto', incoming.protocol.replace(/:$/, ''));
    const method = context.request.method.toUpperCase();
    return fetch(target, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : context.request.body,
      redirect: 'manual',
    });
  }
  return Response.json(
    {
      error: {
        code: 'BACKEND_UNBOUND',
        message: 'Bind BACKEND to Worker "subflow" or configure BACKEND_ORIGIN in Cloudflare Pages.',
      },
    },
    { status: 503 },
  );
}
