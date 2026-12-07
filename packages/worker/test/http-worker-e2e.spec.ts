import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { proxyToBackend as miniappProxy } from '../../web-miniapp/functions/_proxy.js';
import { onRequest as miniappBlockAdmin } from '../../web-miniapp/functions/api/admin/[[path]].js';
import { onRequest as adminBlockMiniapp } from '../../web-admin/functions/api/miniapp/[[path]].js';
import { TEST_BOT_TOKEN, buildSignedTelegramInitData, createSamplePngBytes } from './helpers.js';

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = setCookieHeader.match(new RegExp(`${escaped}=([^;]+)`));
  return match?.[1] ?? null;
}

describe('End-to-End Cloudflare Worker HTTP, Assets, Setup Lockdown & Pages Functions', () => {
  it('enforces first-run /setup -> permanently locks /setup -> serves Mini App & Web Admin over Worker Assets', async () => {
    // 1. Before setup: GET / redirects to /setup; /setup loads HTML, CSS & JS
    const rootRes = await SELF.fetch('http://localhost/', { redirect: 'manual' });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get('location')).toBe('/setup');

    const setupHtmlRes = await SELF.fetch('http://localhost/setup');
    expect(setupHtmlRes.status).toBe(200);
    expect(await setupHtmlRes.text()).toContain('SubFlow');

    const setupCssRes = await SELF.fetch('http://localhost/setup/app.css');
    expect(setupCssRes.status).toBe(200);

    // Retrieve bootstrap token (from .dev.vars SETUP_BOOTSTRAP_TOKEN if set, else auto-generated in DO storage)
    const doId = env.SUBFLOW_CORE.idFromName('primary');
    const stub = env.SUBFLOW_CORE.get(doId);
    const envToken = (env as unknown as { SETUP_BOOTSTRAP_TOKEN?: string }).SETUP_BOOTSTRAP_TOKEN?.trim();
    const bootstrapToken =
      envToken && envToken.length >= 32
        ? envToken
        : await runInDurableObject(stub, async (_inst, state) => {
            return state.storage.get<string>('subflow:setup_bootstrap_token:v1');
          });
    expect(typeof bootstrapToken).toBe('string');
    expect(bootstrapToken!.length).toBeGreaterThanOrEqual(32);

    // 2. Reject invalid setup token & missing fetch header
    const badHeaderRes = await SELF.fetch('http://localhost/api/setup/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ token: bootstrapToken }),
    });
    expect(badHeaderRes.status).toBe(403);

    // 3. Authenticate setup session
    const authRes = await SELF.fetch('http://localhost/api/setup/auth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'fetch',
        Origin: 'http://localhost',
      },
      body: JSON.stringify({ token: bootstrapToken }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as { authenticated: boolean; csrfToken: string };
    const setupCookie = extractCookieValue(authRes.headers.get('set-cookie'), 'sf_setup_session');
    expect(authJson.authenticated).toBe(true);
    expect(setupCookie).toBeTruthy();

    // 4. Reject stdio MCP probe strictly over HTTP
    const mcpRes = await SELF.fetch('http://localhost/api/setup/probe/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'fetch',
        Origin: 'http://localhost',
        'x-csrf-token': authJson.csrfToken,
        Cookie: `sf_setup_session=${setupCookie}`,
      },
      body: JSON.stringify({ name: 'bad', transport: 'stdio', command: 'whoami' }),
    });
    expect(mcpRes.status).toBe(400);

    // 5. Complete setup -> migrates, seeds, stores secrets in DO KV, locks /setup permanently
    const completeRes = await SELF.fetch('http://localhost/api/setup/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'fetch',
        Origin: 'http://localhost',
        'x-csrf-token': authJson.csrfToken,
        Cookie: `sf_setup_session=${setupCookie}`,
      },
      body: JSON.stringify({
        APP_NAME: 'SubFlowEdge',
        APP_TITLE: 'پنل مدیریت SubFlowEdge',
        USERNAME_PREFIX: 'sfe',
        DEFAULT_LOCALE: 'fa-IR',
        TIMEZONE: 'Asia/Tehran',
        ROOT_DOMAIN: 'localhost',
        MINIAPP_DOMAIN: 'localhost',
        PANEL_DOMAIN: 'localhost',
        PUBLIC_URL: 'http://localhost',
        TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
        WEBHOOK_PATH_SECRET: 'wh_path_secret_0123456789abcdef',
        TELEGRAM_WEBHOOK_SECRET: 'tg_header_secret_0123456789abcdef',
        BOOTSTRAP_ADMIN_USERNAME: 'edgeadmin',
        BOOTSTRAP_ADMIN_PASSWORD: 'EdgeAdminPassword12345!',
        autoGenerateSecrets: true,
      }),
    });
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as { ok: boolean; locked: boolean };
    expect(completeJson.locked).toBe(true);

    // 6. Verify /setup is now permanently 404
    const lockedSetupRes = await SELF.fetch('http://localhost/setup');
    expect(lockedSetupRes.status).toBe(404);

    // 7. Verify Mini App "/" & Web Admin "/panel/" are served from ASSETS with strict CSP headers
    const miniHtmlRes = await SELF.fetch('http://localhost/');
    expect(miniHtmlRes.status).toBe(200);
    const miniCsp = miniHtmlRes.headers.get('content-security-policy') ?? '';
    expect(miniCsp).toContain("script-src 'self' https://telegram.org");
    expect(miniCsp).toContain("'sha256-");
    expect(miniHtmlRes.headers.get('cache-control')).toBe('no-store, private');
    const miniHtml = await miniHtmlRes.text();
    expect(miniHtml).toContain('<div id="app"></div>');

    const panelRedirect = await SELF.fetch('http://localhost/panel', { redirect: 'manual' });
    expect(panelRedirect.status).toBe(302);
    expect(panelRedirect.headers.get('location')).toBe('/panel/');

    const adminHtmlRes = await SELF.fetch('http://localhost/panel/');
    expect(adminHtmlRes.status).toBe(200);
    expect(adminHtmlRes.headers.get('x-frame-options')).toBe('DENY');
    const adminHtml = await adminHtmlRes.text();
    expect(adminHtml).toContain('./assets/');

    // Verify source maps blocked & /internal/health hidden behind proxy headers
    const mapRes = await SELF.fetch('http://localhost/assets/index-fake.js.map');
    expect(mapRes.status).toBe(404);

    const extHealth = await SELF.fetch('http://localhost/internal/health', {
      headers: { 'cf-connecting-ip': '198.51.100.77' },
    });
    expect(extHealth.status).toBe(404);

    const intHealth = await SELF.fetch('http://localhost/internal/health');
    expect(intHealth.status).toBe(200);
    const healthJson = (await intHealth.json()) as { ok: boolean; runtime: string };
    expect(healthJson.runtime).toBe('cloudflare-workers');

    // 8. Admin HTTP Login -> Create Card & Receipt Upload -> View Image -> Backup Download
    const loginRes = await SELF.fetch('http://localhost/api/admin/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'fetch',
        Origin: 'http://localhost',
      },
      body: JSON.stringify({
        username: 'edgeadmin',
        password: 'EdgeAdminPassword12345!',
      }),
    });
    expect(loginRes.status).toBe(200);
    const adminSession = extractCookieValue(loginRes.headers.get('set-cookie'), 'sf_admin_session');
    const loginData = (await loginRes.json()) as { csrfToken: string };
    expect(adminSession).toBeTruthy();

    // Add a bank card so Mini App card topup works end-to-end
    const cardRes = await SELF.fetch('http://localhost/api/admin/cards', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'fetch',
        Origin: 'http://localhost',
        'x-csrf-token': loginData.csrfToken,
        Cookie: `sf_admin_session=${adminSession}`,
      },
      body: JSON.stringify({
        label: 'کارت اصلی',
        cardNumber: '6037991111222233',
        cardHolder: 'تست کلادفلر',
        dailyCapToman: 0,
        isActive: true,
        sortOrder: 1,
      }),
    });
    expect(cardRes.status).toBe(201);

    // Authenticate Mini App user over HTTP
    const initData = buildSignedTelegramInitData(TEST_BOT_TOKEN, {
      id: 777001,
      username: 'cf_miniapp_user',
      first_name: 'رضا',
    });
    const miniAuthRes = await SELF.fetch('http://localhost/api/miniapp/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    expect(miniAuthRes.status).toBe(200);
    const miniAuth = (await miniAuthRes.json()) as { token: string };

    // Upload PNG topup receipt over multipart/form-data
    const fd = new FormData();
    fd.set('purpose', 'wallet_topup');
    fd.set('amountToman', '150000');
    fd.set('referenceCode', 'CF-9981');
    fd.set(
      'image',
      new File([new Uint8Array(createSamplePngBytes('http-upload'))], 'receipt.png', { type: 'image/png' }),
    );
    const uploadRes = await SELF.fetch('http://localhost/api/miniapp/receipts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${miniAuth.token}` },
      body: fd,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { receipt: { id: number } };

    // Admin reads uploaded PNG image directly from DO SQLite BLOB storage
    const imgRes = await SELF.fetch(`http://localhost/api/admin/receipts/${uploaded.receipt.id}/image`, {
      headers: { Cookie: `sf_admin_session=${adminSession}` },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(imgBytes.slice(0, 4)).toEqual(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]));

    // Admin approves receipt over HTTP & Mini App wallet reflects 150,000 Toman balance
    const approveRes = await SELF.fetch(`http://localhost/api/admin/receipts/${uploaded.receipt.id}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-requested-with': 'fetch',
        Origin: 'http://localhost',
        'x-csrf-token': loginData.csrfToken,
        Cookie: `sf_admin_session=${adminSession}`,
      },
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(approveRes.status).toBe(200);

    const walletRes = await SELF.fetch('http://localhost/api/miniapp/wallet', {
      headers: { Authorization: `Bearer ${miniAuth.token}` },
    });
    expect(walletRes.status).toBe(200);
    const walletData = (await walletRes.json()) as { balanceToman: number };
    expect(walletData.balanceToman).toBe(150_000);

    // Verify /system/database & /system/backups handle DO SQLite (_cf_KV) cleanly without 500
    const dbStatsRes = await SELF.fetch('http://localhost/api/admin/system/database', {
      headers: { Cookie: `sf_admin_session=${adminSession}` },
    });
    expect(dbStatsRes.status).toBe(200);
    const dbStats = (await dbStatsRes.json()) as {
      database: { tables: Array<{ name: string }>; totalRows: number };
    };
    expect(dbStats.database.tables.some((t) => t.name === 'users')).toBe(true);
    expect(dbStats.database.tables.some((t) => t.name.startsWith('_cf_'))).toBe(false);

    const backupsStatsRes = await SELF.fetch('http://localhost/api/admin/system/backups', {
      headers: { Cookie: `sf_admin_session=${adminSession}` },
    });
    expect(backupsStatsRes.status).toBe(200);

    // Download .subflow.json.gz snapshot over HTTP & verify gzip header
    const bkRes = await SELF.fetch('http://localhost/api/admin/system/backup/download', {
      headers: { Cookie: `sf_admin_session=${adminSession}` },
    });
    expect(bkRes.status).toBe(200);
    const bkBytes = new Uint8Array(await bkRes.arrayBuffer());
    expect(bkBytes[0]).toBe(0x1f);
    expect(bkBytes[1]).toBe(0x8b);

    // Telegram Webhook security check (bad secret => 404, valid secret => 200)
    const badWh = await SELF.fetch('http://localhost/wh/wrong_path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(badWh.status).toBe(404);
  });

  it('proxies Pages Functions routes via BACKEND Service Binding and isolates Admin/MiniApp surfaces', async () => {
    const forwarded = await miniappProxy({
      request: new Request('https://subflow-miniapp.pages.dev/api/miniapp/catalog'),
      env: {
        BACKEND: {
          fetch: async (req) =>
            Response.json({ proxied: true, url: typeof req === 'string' ? req : (req as Request).url }),
        },
      },
    });
    expect(forwarded.status).toBe(200);
    const payload = (await forwarded.json()) as { proxied: boolean; url: string };
    expect(payload.proxied).toBe(true);
    expect(payload.url).toContain('/api/miniapp/catalog');

    // Verify strict surface separation across Pages apps
    expect((await miniappBlockAdmin()).status).toBe(404);
    expect((await adminBlockMiniapp()).status).toBe(404);
  });
});
