import fs from 'node:fs';
import path from 'node:path';
import {
  assertValidCloudflareName,
  applyTempPagesBackendService,
  buildWorkerInstallerConfig,
  ensureCloudflareAuth,
  ensurePagesProject,
  ensureR2Bucket,
  generateRandomAdminPassword,
  generateSecretsBundle,
  parseWorkersDevUrl,
  pushSecretsBulk,
  registerAndVerifyWebhook,
  resolveWranglerJs,
  validateTelegramBotToken,
} from './cloudflare.js';
import {
  SystemCommandRunner,
  detectSystemTools,
  ensureWorkspaceRepo,
  type CommandRunner,
} from './exec.js';
import { getMessages } from './i18n.js';
import type { InstallerPlan, InstallerResult } from './types.js';

export interface InstallerDependencies {
  runner?: CommandRunner;
  fetchFn?: typeof fetch;
  log?: (msg: string) => void;
}

function normalizeHostInput(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function writeCredentialsReceipt(opts: {
  workspaceDir: string;
  workerName: string;
  result: Omit<InstallerResult, 'credentialsFilePath'>;
  secrets: Record<string, string>;
}): string {
  const safeName = opts.workerName.replace(/[^a-z0-9-]/gi, '-');
  const txtPath = path.join(opts.workspaceDir, `.subflow-credentials-${safeName}.txt`);
  const content = [
    `SubFlow CF Deployment Summary (${new Date().toISOString()})`,
    `Cloudflare Account: ${opts.result.accountName} (${opts.result.accountId})`,
    `Topology: ${opts.result.topology} | Setup Mode: ${opts.result.setupMode}`,
    `Worker URL: ${opts.result.workerUrl}`,
    `Mini App URL: ${opts.result.miniappUrl}`,
    `Admin Panel URL: ${opts.result.adminUrl}`,
    opts.result.setupUrl ? `Setup Wizard URL: ${opts.result.setupUrl}` : null,
    opts.result.botUsername ? `Telegram Bot: https://t.me/${opts.result.botUsername}` : null,
    opts.result.webhookUrl ? `Webhook URL: ${opts.result.webhookUrl}` : null,
    opts.result.r2BucketName ? `R2 Bucket: ${opts.result.r2BucketName}` : null,
    `Admin Username: ${opts.result.adminUsername}`,
    `Admin Password: ${opts.result.adminPassword}`,
    '',
    'Generated Secrets (keep offline & private — already stored securely as Cloudflare Worker Secrets):',
    ...Object.entries(opts.secrets)
      .filter(([, v]) => v && v.trim() !== '')
      .map(([k, v]) => `${k}=${v}`),
    '',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  fs.writeFileSync(txtPath, content, { mode: 0o600 });
  return txtPath;
}

async function verifyUrlReachable(
  url: string,
  fetchFn: typeof fetch,
  warnings: string[],
): Promise<void> {
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchFn(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status < 500) return;
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  warnings.push(`Edge probe for ${url} returned ${lastErr} (DNS/TLS propagation may take up to 60s).`);
}

export async function runInstallerWorkflow(
  plan: InstallerPlan,
  deps: InstallerDependencies = {},
): Promise<InstallerResult> {
  const runner = deps.runner ?? new SystemCommandRunner();
  const fetchFn = deps.fetchFn ?? fetch;
  const log = deps.log ?? ((m: string) => console.log(m));
  const msg = getMessages(plan.lang);

  const workerName = assertValidCloudflareName(plan.workerName, 'Worker name');
  const miniappPagesName = assertValidCloudflareName(plan.miniappPagesName, 'Mini App Pages project');
  const adminPagesName = assertValidCloudflareName(plan.adminPagesName, 'Admin Pages project');
  const r2BucketName = plan.enableR2
    ? assertValidCloudflareName(plan.r2BucketName || 'subflow-receipts', 'R2 bucket name')
    : '';

  // 1. Verify system tools
  log(msg.stepPrereqs);
  const tools = detectSystemTools();
  if (!tools.nodeBin || tools.nodeMajor < 22) {
    throw new Error('Node.js >= 22.0.0 is required on system PATH.');
  }
  if (!tools.npmBin) {
    throw new Error('npm is required on system PATH.');
  }
  if (!tools.gitBin) {
    throw new Error('Git is required on system PATH.');
  }

  // 2. Ensure workspace repo & node_modules
  log(msg.stepRepo);
  const { workspaceDir } = await ensureWorkspaceRepo({
    workspaceDir: plan.workspaceDir,
    repoUrl: plan.repoUrl,
    branch: plan.branch,
    gitBin: tools.gitBin,
    npmBin: tools.npmBin,
    runner,
  });

  const wranglerJs = resolveWranglerJs(workspaceDir);
  const cfEnv: Record<string, string | undefined> = {
    ...(plan.cfApiToken ? { CLOUDFLARE_API_TOKEN: plan.cfApiToken } : {}),
    ...(plan.cfAccountId ? { CLOUDFLARE_ACCOUNT_ID: plan.cfAccountId } : {}),
  };

  // 3. Ensure Wrangler login / API auth
  log(msg.stepAuth);
  const identity = await ensureCloudflareAuth({
    nodeBin: tools.nodeBin,
    wranglerJs,
    workspaceDir,
    cfEnv,
    runner,
    onOpeningLogin: () => log(msg.cfOpeningLogin),
  });
  log(`${msg.cfLoggedInAs} ${identity.accountName} (${identity.accountId})`);
  if (!cfEnv.CLOUDFLARE_ACCOUNT_ID) {
    cfEnv.CLOUDFLARE_ACCOUNT_ID = identity.accountId;
  }

  // 4. Validate Telegram Bot Token (mandatory in full-cli mode, optional in web-setup mode)
  log(msg.stepConfig);
  let botInfo: { id: number; username: string; firstName: string } | null = null;
  if (plan.telegramBotToken.trim()) {
    botInfo = await validateTelegramBotToken(plan.telegramBotToken, fetchFn);
    log(`${msg.botVerified} @${botInfo.username} (ID: ${botInfo.id})`);
  } else if (plan.setupMode === 'full-cli') {
    throw new Error('TELEGRAM_BOT_TOKEN is required when setupMode is full-cli.');
  }

  const effectivePlan: InstallerPlan = {
    ...plan,
    workerName,
    miniappPagesName,
    adminPagesName,
    r2BucketName,
    adminUsername: plan.adminUsername.trim() || 'admin',
    adminPassword:
      plan.adminPassword.trim().length >= 10
        ? plan.adminPassword.trim()
        : generateRandomAdminPassword(16),
  };

  // 5. Build entire workspace cleanly
  if (!effectivePlan.skipBuild) {
    log(msg.stepBuild);
    const buildRes = await runner.exec(tools.npmBin, ['run', 'build'], {
      cwd: workspaceDir,
      stream: true,
    });
    if (buildRes.exitCode !== 0) {
      throw new Error(`Workspace build failed (exit ${buildRes.exitCode}).`);
    }
  }

  // 6. Provision optional R2 + Pages projects cleanly before deploy
  log(msg.stepResources);
  if (effectivePlan.enableR2 && r2BucketName) {
    await ensureR2Bucket({
      nodeBin: tools.nodeBin,
      wranglerJs,
      workspaceDir,
      bucketName: r2BucketName,
      cfEnv,
      runner,
    });
  }
  if (effectivePlan.topology === 'split-pages') {
    await ensurePagesProject({
      nodeBin: tools.nodeBin,
      wranglerJs,
      workspaceDir,
      projectName: miniappPagesName,
      cfEnv,
      runner,
    });
    await ensurePagesProject({
      nodeBin: tools.nodeBin,
      wranglerJs,
      workspaceDir,
      projectName: adminPagesName,
      cfEnv,
      runner,
    });
  }

  // 7. Deploy Worker + optional Pages using temporary .wrangler.installer.jsonc configs
  log(msg.stepDeploy);
  const cleanupFns: Array<() => void> = [];
  const warnings: string[] = [];

  try {
    const workerCfgPath = buildWorkerInstallerConfig({ workspaceDir, plan: effectivePlan });
    cleanupFns.push(() => {
      try {
        if (fs.existsSync(workerCfgPath)) fs.unlinkSync(workerCfgPath);
      } catch {
        // ignore cleanup error
      }
    });

    const deployWorkerRes = await runner.exec(
      tools.nodeBin,
      [wranglerJs, 'deploy', '--config', workerCfgPath],
      { cwd: workspaceDir, env: cfEnv, stream: true },
    );
    if (deployWorkerRes.exitCode !== 0) {
      throw new Error(`Worker deployment failed (${deployWorkerRes.exitCode}).`);
    }

    const parsedWorkerUrl =
      parseWorkersDevUrl(`${deployWorkerRes.stdout}\n${deployWorkerRes.stderr}`) ??
      `https://${workerName}.workers.dev`;

    let miniappOrigin = parsedWorkerUrl;
    let adminBaseUrl = `${parsedWorkerUrl}/panel/`;

    if (effectivePlan.topology === 'split-pages') {
      cleanupFns.push(
        applyTempPagesBackendService({
          workspaceDir,
          pkgSubdir: 'web-miniapp',
          projectName: miniappPagesName,
          workerName,
        }),
        applyTempPagesBackendService({
          workspaceDir,
          pkgSubdir: 'web-admin',
          projectName: adminPagesName,
          workerName,
        }),
      );

      const miniPkgDir = path.join(workspaceDir, 'packages', 'web-miniapp');
      const adminPkgDir = path.join(workspaceDir, 'packages', 'web-admin');

      const deployMini = await runner.exec(
        tools.nodeBin,
        [
          wranglerJs,
          'pages',
          'deploy',
          'dist',
          `--project-name=${miniappPagesName}`,
          '--branch=main',
          '--commit-dirty=true',
        ],
        { cwd: miniPkgDir, env: cfEnv, stream: true },
      );
      if (deployMini.exitCode !== 0) {
        throw new Error(`Mini App Pages deployment failed (${deployMini.exitCode}).`);
      }

      const deployAdmin = await runner.exec(
        tools.nodeBin,
        [
          wranglerJs,
          'pages',
          'deploy',
          'dist',
          `--project-name=${adminPagesName}`,
          '--branch=main',
          '--commit-dirty=true',
        ],
        { cwd: adminPkgDir, env: cfEnv, stream: true },
      );
      if (deployAdmin.exitCode !== 0) {
        throw new Error(`Admin Pages deployment failed (${deployAdmin.exitCode}).`);
      }

      miniappOrigin = `https://${miniappPagesName}.pages.dev`;
      adminBaseUrl = `https://${adminPagesName}.pages.dev/`;
    }

    const customMiniHost = normalizeHostInput(effectivePlan.miniappDomain);
    const customPanelHost = normalizeHostInput(effectivePlan.panelDomain);
    const customPublic = effectivePlan.publicUrl.trim().replace(/\/+$/, '');

    const finalMiniHost = customMiniHost || new URL(miniappOrigin).hostname;
    const finalPanelHost = customPanelHost || new URL(adminBaseUrl).hostname;
    const finalPublicUrl =
      customPublic || (customMiniHost ? `https://${customMiniHost}` : miniappOrigin);

    const finalMiniappUrl = `https://${finalMiniHost}/`;
    const finalAdminUrl =
      effectivePlan.topology === 'unified' && finalPanelHost === finalMiniHost
        ? `https://${finalPanelHost}/panel/`
        : `https://${finalPanelHost}/`;

    // Generate & push secrets cleanly via wrangler secret bulk
    const generated = generateSecretsBundle();
    const secretsToPush: Record<string, string> =
      effectivePlan.setupMode === 'web-setup'
        ? {
            SETUP_BOOTSTRAP_TOKEN: generated.SETUP_BOOTSTRAP_TOKEN,
            ...(effectivePlan.publicUrl ? { PUBLIC_URL: finalPublicUrl } : {}),
            ...(customMiniHost ? { MINIAPP_DOMAIN: customMiniHost } : {}),
            ...(customPanelHost ? { PANEL_DOMAIN: customPanelHost } : {}),
          }
        : {
            NODE_ENV: 'production',
            APP_NAME: effectivePlan.appName.trim() || 'SubFlow',
            APP_TITLE: effectivePlan.appTitle.trim() || 'پنل مدیریت SubFlow',
            USERNAME_PREFIX: effectivePlan.usernamePrefix.trim() || 'sf',
            DEFAULT_LOCALE: 'fa-IR',
            TIMEZONE: 'Asia/Tehran',
            TELEGRAM_BOT_TOKEN: effectivePlan.telegramBotToken.trim(),
            WEBHOOK_PATH_SECRET: generated.WEBHOOK_PATH_SECRET,
            TELEGRAM_WEBHOOK_SECRET: generated.TELEGRAM_WEBHOOK_SECRET,
            MINIAPP_JWT_SECRET: generated.MINIAPP_JWT_SECRET,
            ADMIN_SESSION_SECRET: generated.ADMIN_SESSION_SECRET,
            APP_ENCRYPTION_KEY: generated.APP_ENCRYPTION_KEY,
            BACKUP_ENCRYPTION_KEY: generated.BACKUP_ENCRYPTION_KEY,
            BOOTSTRAP_ADMIN_USERNAME: effectivePlan.adminUsername,
            BOOTSTRAP_ADMIN_PASSWORD: effectivePlan.adminPassword,
            ...(effectivePlan.adminTelegramId.trim()
              ? {
                  BOOTSTRAP_ADMIN_TELEGRAM_ID: effectivePlan.adminTelegramId.trim(),
                  ADMIN_IDS: effectivePlan.adminTelegramId.trim(),
                }
              : {}),
            ...(effectivePlan.receiptArchiveChannelId.trim()
              ? { RECEIPT_ARCHIVE_CHANNEL_ID: effectivePlan.receiptArchiveChannelId.trim() }
              : {}),
            ...(effectivePlan.adminAlertChannelId.trim()
              ? { ADMIN_ALERT_CHANNEL_ID: effectivePlan.adminAlertChannelId.trim() }
              : {}),
            ROOT_DOMAIN: effectivePlan.rootDomain.trim() || finalMiniHost,
            MINIAPP_DOMAIN: finalMiniHost,
            PANEL_DOMAIN: finalPanelHost,
            PUBLIC_URL: finalPublicUrl,
          };

    await pushSecretsBulk({
      nodeBin: tools.nodeBin,
      wranglerJs,
      workspaceDir,
      configPath: workerCfgPath,
      secrets: secretsToPush,
      cfEnv,
      runner,
    });

    // Register Telegram Webhook immediately in full-cli mode
    let webhookUrl: string | null = null;
    if (effectivePlan.setupMode === 'full-cli' && effectivePlan.telegramBotToken.trim()) {
      webhookUrl = `${finalPublicUrl}/wh/${generated.WEBHOOK_PATH_SECRET}`;
      await registerAndVerifyWebhook({
        botToken: effectivePlan.telegramBotToken.trim(),
        webhookUrl,
        secretToken: generated.TELEGRAM_WEBHOOK_SECRET,
        fetchFn,
      });
    }

    // Optional automated VPS SQLite database import
    if (effectivePlan.fromVpsDbPath && effectivePlan.setupMode === 'full-cli') {
      log(msg.stepMigrate);
      const compatCli = path.join(workspaceDir, 'packages', 'compat', 'dist', 'cli.js');
      const migrateArgs = [
        compatCli,
        'vps-to-cf',
        effectivePlan.fromVpsDbPath,
        ...(effectivePlan.receiptsDir ? ['--receipts-dir', effectivePlan.receiptsDir] : []),
        ...(effectivePlan.vpsEncryptionKey
          ? ['--from-key', effectivePlan.vpsEncryptionKey, '--to-key', secretsToPush.APP_ENCRYPTION_KEY!]
          : []),
        '--push-url',
        finalAdminUrl.replace(/\/panel\/$/, ''),
        '--push-user',
        effectivePlan.adminUsername,
        '--push-pass',
        effectivePlan.adminPassword,
      ];
      const migRes = await runner.exec(tools.nodeBin, migrateArgs, {
        cwd: workspaceDir,
        stream: true,
      });
      if (migRes.exitCode !== 0) {
        warnings.push(`VPS database auto-import returned code ${migRes.exitCode}: ${migRes.stderr || migRes.stdout}`);
      }
    }

    // Live edge probes
    if (!effectivePlan.skipVerify) {
      log(msg.stepVerify);
      const probeTarget =
        effectivePlan.setupMode === 'web-setup'
          ? `${finalPublicUrl}/setup`
          : finalMiniappUrl;
      await verifyUrlReachable(probeTarget, fetchFn, warnings);
      if (effectivePlan.setupMode === 'full-cli') {
        await verifyUrlReachable(finalAdminUrl, fetchFn, warnings);
      }
    }

    const partialResult: Omit<InstallerResult, 'credentialsFilePath'> = {
      ok: true,
      topology: effectivePlan.topology,
      setupMode: effectivePlan.setupMode,
      workspaceDir,
      accountId: identity.accountId,
      accountName: identity.accountName,
      workerName,
      workerUrl: parsedWorkerUrl,
      miniappUrl: finalMiniappUrl,
      adminUrl: finalAdminUrl,
      setupUrl: effectivePlan.setupMode === 'web-setup' ? `${finalPublicUrl}/setup` : null,
      webhookUrl,
      botUsername: botInfo?.username ?? null,
      r2BucketName: effectivePlan.enableR2 ? r2BucketName : null,
      adminUsername: effectivePlan.adminUsername,
      adminPassword: effectivePlan.adminPassword,
      warnings,
    };

    const credentialsFilePath = writeCredentialsReceipt({
      workspaceDir,
      workerName,
      result: partialResult,
      secrets: secretsToPush,
    });

    return {
      ...partialResult,
      credentialsFilePath,
    };
  } finally {
    for (const fn of cleanupFns) {
      fn();
    }
  }
}
