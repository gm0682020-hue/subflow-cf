import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyTempPagesBackendService,
  buildWorkerInstallerConfig,
  parseInstallerCliArgs,
  parseWhoamiOutput,
  parseWorkersDevUrl,
  runInstallerWorkflow,
  stripJsonComments,
  type CommandRunner,
  type ExecResult,
  type InstallerPlan,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempRepoFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-inst-test-'));
  tempDirs.push(dir);

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'subflow-cf' }));
  fs.mkdirSync(path.join(dir, 'node_modules', 'wrangler', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), '// stub\n');

  fs.mkdirSync(path.join(dir, 'packages', 'worker'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'packages', 'worker', 'wrangler.jsonc'),
    `{
      // sample jsonc comment
      "name": "subflow",
      "main": "src/worker.ts",
      "vars": {
        "CLOUDFLARE_DEPLOYMENT": "1",
        "ALLOW_SETUP": "true"
      }
    }`,
  );

  for (const pkg of ['web-miniapp', 'web-admin'] as const) {
    const pkgDir = path.join(dir, 'packages', pkg);
    fs.mkdirSync(path.join(pkgDir, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'wrangler.jsonc'),
      JSON.stringify(
        {
          name: pkg === 'web-miniapp' ? 'subflow-miniapp' : 'subflow-admin',
          pages_build_output_dir: './dist',
          services: [{ binding: 'BACKEND', service: 'subflow' }],
        },
        null,
        2,
      ),
    );
  }

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@subflow/installer automated Cloudflare CLI wizard', () => {
  it('parses wrangler whoami, workers.dev URLs, JSONC comments, and CLI args accurately', () => {
    const parsedJson = JSON.parse(
      stripJsonComments(`{
        // line comment
        "url": "https://example.com//path", /* trailing block */
        "trailing": [1, 2,],
      }`),
    ) as { url: string; trailing: number[] };
    expect(parsedJson.url).toBe('https://example.com//path');
    expect(parsedJson.trailing).toEqual([1, 2]);

    const who = parseWhoamiOutput(
      '│ Test Account │ 0123456789abcdef0123456789abcdef │',
    );
    expect(who).toEqual({
      accountName: 'Test Account',
      accountId: '0123456789abcdef0123456789abcdef',
    });

    expect(
      parseWorkersDevUrl('Published subflow (1.2s)\n  https://subflow-edge.demo.workers.dev\n'),
    ).toBe('https://subflow-edge.demo.workers.dev');

    const { flags, boolFlags } = parseInstallerCliArgs([
      '--non-interactive',
      '--mode=split-pages',
      '--worker-name',
      'my-subflow',
    ]);
    expect(boolFlags.has('--non-interactive')).toBe(true);
    expect(flags.get('--mode')).toBe('split-pages');
    expect(flags.get('--worker-name')).toBe('my-subflow');
  });

  it('orchestrates unified Worker + R2 + secret bulk + Telegram webhook cleanly without dirtying repo files', async () => {
    const workspaceDir = createTempRepoFixture();
    const calls: Array<{ args: string[]; stdin?: string; cwd?: string }> = [];

    const mockRunner: CommandRunner = {
      async exec(_cmd, args, opts): Promise<ExecResult> {
        calls.push({ args, stdin: opts?.stdin, cwd: opts?.cwd });
        const joined = args.join(' ');
        if (joined.includes('whoami')) {
          return {
            exitCode: 0,
            stdout: '│ SubFlow Edge │ abcdef0123456789abcdef0123456789 │',
            stderr: '',
          };
        }
        if (joined.includes('deploy --config')) {
          return {
            exitCode: 0,
            stdout: 'Uploaded custom-subflow\nhttps://custom-subflow.edge-acc.workers.dev\n',
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    };

    let registeredWebhookUrl = '';
    const mockFetch: typeof fetch = async (urlInput, init) => {
      const url = String(urlInput);
      if (url.includes('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 777001, username: 'subflow_demo_bot', first_name: 'SubFlowDemo' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/setWebhook')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { url: string };
        registeredWebhookUrl = body.url;
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (url.includes('/getWebhookInfo')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { url: registeredWebhookUrl, pending_update_count: 0 },
          }),
          { status: 200 },
        );
      }
      return new Response('<html>ok</html>', { status: 200 });
    };

    const plan: InstallerPlan = {
      lang: 'fa',
      workspaceDir,
      repoUrl: 'https://github.com/gm0682020-hue/subflow-cf.git',
      branch: 'main',
      topology: 'unified',
      setupMode: 'full-cli',
      workerName: 'custom-subflow',
      miniappPagesName: 'custom-miniapp',
      adminPagesName: 'custom-admin',
      enableR2: true,
      r2BucketName: 'custom-receipts',
      appName: 'EdgeVPN',
      appTitle: 'پنل EdgeVPN',
      usernamePrefix: 'ev',
      telegramBotToken: '123456789:TEST_TOKEN_SAMPLE_PLACEHOLDER_0123456',
      adminUsername: 'superadmin',
      adminPassword: 'SuperStrongPass123!',
      adminTelegramId: '100200300',
      receiptArchiveChannelId: '-100999888',
      adminAlertChannelId: '',
      rootDomain: '',
      miniappDomain: '',
      panelDomain: '',
      publicUrl: '',
      nonInteractive: true,
    };

    const result = await runInstallerWorkflow(plan, {
      runner: mockRunner,
      fetchFn: mockFetch,
      log: () => {},
    });

    expect(result.ok).toBe(true);
    expect(result.workerUrl).toBe('https://custom-subflow.edge-acc.workers.dev');
    expect(result.miniappUrl).toBe('https://custom-subflow.edge-acc.workers.dev/');
    expect(result.adminUrl).toBe('https://custom-subflow.edge-acc.workers.dev/panel/');
    expect(result.botUsername).toBe('subflow_demo_bot');
    expect(result.r2BucketName).toBe('custom-receipts');
    expect(result.webhookUrl).toContain('https://custom-subflow.edge-acc.workers.dev/wh/');
    expect(fs.existsSync(result.credentialsFilePath)).toBe(true);

    // Ensure R2 bucket create, build, deploy & secret bulk executed cleanly
    expect(calls.some((c) => c.args.includes('r2') && c.args.includes('custom-receipts'))).toBe(true);
    const bulkCall = calls.find((c) => c.args.includes('secret') && c.args.includes('bulk'));
    expect(bulkCall).toBeDefined();
    const bulkPayload = JSON.parse(bulkCall!.stdin!) as Record<string, string>;
    expect(bulkPayload.BOOTSTRAP_ADMIN_USERNAME).toBe('superadmin');
    expect(bulkPayload.RECEIPT_ARCHIVE_CHANNEL_ID).toBe('-100999888');
    expect(bulkPayload.MINIAPP_DOMAIN).toBe('custom-subflow.edge-acc.workers.dev');

    // Temporary .wrangler.installer.jsonc cleaned up completely
    expect(
      fs.existsSync(path.join(workspaceDir, 'packages', 'worker', '.wrangler.installer.jsonc')),
    ).toBe(false);
  });

  it('orchestrates split Cloudflare Pages + web-setup mode and restores pages wrangler.jsonc', async () => {
    const workspaceDir = createTempRepoFixture();
    const origMiniRaw = fs.readFileSync(
      path.join(workspaceDir, 'packages', 'web-miniapp', 'wrangler.jsonc'),
      'utf8',
    );
    const calls: string[][] = [];

    const mockRunner: CommandRunner = {
      async exec(_cmd, args): Promise<ExecResult> {
        calls.push(args);
        if (args.includes('whoami')) {
          return {
            exitCode: 0,
            stdout: '│ SubFlow Account │ 11112222333344445555666677778888 │',
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: 'https://edge-api.acc.workers.dev\n', stderr: '' };
      },
    };

    const plan: InstallerPlan = {
      lang: 'en',
      workspaceDir,
      repoUrl: 'https://github.com/gm0682020-hue/subflow-cf.git',
      branch: 'main',
      topology: 'split-pages',
      setupMode: 'web-setup',
      workerName: 'edge-api',
      miniappPagesName: 'edge-miniapp',
      adminPagesName: 'edge-admin',
      enableR2: false,
      r2BucketName: '',
      appName: 'SubFlow',
      appTitle: 'SubFlow Admin',
      usernamePrefix: 'sf',
      telegramBotToken: '',
      adminUsername: 'admin',
      adminPassword: '',
      adminTelegramId: '',
      receiptArchiveChannelId: '',
      adminAlertChannelId: '',
      rootDomain: '',
      miniappDomain: '',
      panelDomain: '',
      publicUrl: '',
      skipVerify: true,
      nonInteractive: true,
    };

    const result = await runInstallerWorkflow(plan, {
      runner: mockRunner,
      fetchFn: (async () => new Response('ok')) as typeof fetch,
      log: () => {},
    });

    expect(result.topology).toBe('split-pages');
    expect(result.setupMode).toBe('web-setup');
    expect(result.setupUrl).toBe('https://edge-miniapp.pages.dev/setup');
    expect(result.miniappUrl).toBe('https://edge-miniapp.pages.dev/');
    expect(result.adminUrl).toBe('https://edge-admin.pages.dev/');
    expect(calls.some((a) => a.includes('pages') && a.includes('edge-miniapp'))).toBe(true);
    expect(calls.some((a) => a.includes('pages') && a.includes('edge-admin'))).toBe(true);

    // Pages wrangler.jsonc restored identically after deploy!
    expect(
      fs.readFileSync(path.join(workspaceDir, 'packages', 'web-miniapp', 'wrangler.jsonc'), 'utf8'),
    ).toBe(origMiniRaw);

    // Quick sanity on helper functions directly
    const tmpCfg = buildWorkerInstallerConfig({ workspaceDir, plan: { ...plan, enableR2: true, r2BucketName: 'r2b' } });
    expect(fs.readFileSync(tmpCfg, 'utf8')).toContain('"bucket_name": "r2b"');
    const restoreFn = applyTempPagesBackendService({
      workspaceDir,
      pkgSubdir: 'web-miniapp',
      projectName: 'p2',
      workerName: 'w2',
    });
    expect(
      fs.readFileSync(path.join(workspaceDir, 'packages', 'web-miniapp', 'wrangler.jsonc'), 'utf8'),
    ).toContain('"service": "w2"');
    restoreFn();
    expect(
      fs.readFileSync(path.join(workspaceDir, 'packages', 'web-miniapp', 'wrangler.jsonc'), 'utf8'),
    ).toBe(origMiniRaw);
  });
});
