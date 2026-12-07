import path from 'node:path';
import readline from 'node:readline/promises';
import { validateTelegramBotToken } from './cloudflare.js';
import { isSubflowCfWorkspace } from './exec.js';
import { getMessages } from './i18n.js';
import type { DeployTopology, InstallerLang, InstallerPlan, SetupMode } from './types.js';

export const DEFAULT_REPO_URL = 'https://github.com/gm0682020-hue/subflow-cf.git';

export function parseInstallerCliArgs(argv: string[]) {
  const flags = new Map<string, string>();
  const boolFlags = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) continue;
    const eqIdx = arg.indexOf('=');
    if (eqIdx > 0) {
      flags.set(arg.slice(0, eqIdx), arg.slice(eqIdx + 1));
      continue;
    }
    if (
      [
        '--help',
        '--version',
        '--non-interactive',
        '--no-r2',
        '--skip-build',
        '--skip-verify',
        '--pause',
        '--json',
      ].includes(arg)
    ) {
      boolFlags.add(arg);
      continue;
    }
    const val = argv[i + 1];
    if (val === undefined) {
      throw new Error(`Missing value for flag ${arg}`);
    }
    i++;
    flags.set(arg, val);
  }

  return { flags, boolFlags };
}

export function detectDefaultWorkspaceDir(): string {
  if (isSubflowCfWorkspace(process.cwd())) {
    return process.cwd();
  }
  const exeDir = path.dirname(process.execPath);
  if (isSubflowCfWorkspace(exeDir)) {
    return exeDir;
  }
  return path.resolve(process.cwd(), 'subflow-cf');
}

export async function collectInstallerPlan(argv: string[]): Promise<InstallerPlan> {
  const { flags, boolFlags } = parseInstallerCliArgs(argv);
  const nonInteractive = boolFlags.has('--non-interactive');

  if (nonInteractive) {
    const lang: InstallerLang = flags.get('--lang') === 'en' ? 'en' : 'fa';
    const topology: DeployTopology =
      flags.get('--mode') === 'split-pages' ? 'split-pages' : 'unified';
    const setupMode: SetupMode =
      flags.get('--setup-mode') === 'web-setup' ? 'web-setup' : 'full-cli';
    const r2BucketName = flags.get('--r2-bucket') ?? '';
    const enableR2 = !boolFlags.has('--no-r2') && Boolean(r2BucketName);

    return {
      lang,
      workspaceDir: path.resolve(flags.get('--dir') ?? detectDefaultWorkspaceDir()),
      repoUrl: flags.get('--repo') ?? DEFAULT_REPO_URL,
      branch: flags.get('--branch') ?? 'main',
      topology,
      setupMode,
      workerName: flags.get('--worker-name') ?? 'subflow',
      miniappPagesName: flags.get('--miniapp-pages') ?? 'subflow-miniapp',
      adminPagesName: flags.get('--admin-pages') ?? 'subflow-admin',
      enableR2,
      r2BucketName: r2BucketName || 'subflow-receipts',
      appName: flags.get('--app-name') ?? 'SubFlow',
      appTitle: flags.get('--app-title') ?? 'پنل مدیریت SubFlow',
      usernamePrefix: flags.get('--prefix') ?? 'sf',
      telegramBotToken: flags.get('--bot-token') ?? process.env.TELEGRAM_BOT_TOKEN ?? '',
      adminUsername: flags.get('--admin-user') ?? 'admin',
      adminPassword: flags.get('--admin-pass') ?? process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '',
      adminTelegramId: flags.get('--admin-tg-id') ?? '',
      receiptArchiveChannelId: flags.get('--archive-channel') ?? '',
      adminAlertChannelId: flags.get('--alert-channel') ?? '',
      rootDomain: flags.get('--root-domain') ?? '',
      miniappDomain: flags.get('--miniapp-domain') ?? '',
      panelDomain: flags.get('--panel-domain') ?? '',
      publicUrl: flags.get('--public-url') ?? '',
      cfApiToken: flags.get('--cf-token') ?? process.env.CLOUDFLARE_API_TOKEN,
      cfAccountId: flags.get('--cf-account-id') ?? process.env.CLOUDFLARE_ACCOUNT_ID,
      fromVpsDbPath: flags.get('--from-vps-db'),
      receiptsDir: flags.get('--receipts-dir'),
      vpsEncryptionKey: flags.get('--vps-key'),
      skipBuild: boolFlags.has('--skip-build'),
      skipVerify: boolFlags.has('--skip-verify'),
      nonInteractive: true,
    };
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    let lang: InstallerLang = flags.get('--lang') === 'en' ? 'en' : 'fa';
    if (!flags.has('--lang')) {
      console.log('');
      console.log('==========================================================');
      console.log('  SubFlow CF — Automated Cloudflare Installer / نصب خودکار');
      console.log('==========================================================');
      const langPick = (await rl.question('Language / زبان: [1] فارسی  [2] English (1): ')).trim();
      lang = langPick === '2' || langPick.toLowerCase().startsWith('e') ? 'en' : 'fa';
    }

    const msg = getMessages(lang);
    console.log(`\n${msg.bannerTitle}`);
    console.log(`${msg.bannerSubtitle}\n`);

    const defaultDir = flags.get('--dir') ?? detectDefaultWorkspaceDir();
    const dirAns = (await rl.question(`${msg.promptWorkspaceDir} [${defaultDir}]: `)).trim();
    const workspaceDir = path.resolve(dirAns || defaultDir);

    const topoPick = flags.get('--mode')
      ? flags.get('--mode') === 'split-pages'
        ? '2'
        : '1'
      : (await rl.question(msg.promptTopology)).trim();
    const topology: DeployTopology = topoPick === '2' ? 'split-pages' : 'unified';

    const modePick = flags.get('--setup-mode')
      ? flags.get('--setup-mode') === 'web-setup'
        ? '2'
        : '1'
      : (await rl.question(msg.promptSetupMode)).trim();
    const setupMode: SetupMode = modePick === '2' ? 'web-setup' : 'full-cli';

    const defWorker = flags.get('--worker-name') ?? 'subflow';
    const workerName = (await rl.question(`${msg.promptWorkerName} [${defWorker}]: `)).trim() || defWorker;

    let miniappPagesName = flags.get('--miniapp-pages') ?? 'subflow-miniapp';
    let adminPagesName = flags.get('--admin-pages') ?? 'subflow-admin';
    if (topology === 'split-pages') {
      miniappPagesName =
        (await rl.question(`${msg.promptMiniappPages} [${miniappPagesName}]: `)).trim() ||
        miniappPagesName;
      adminPagesName =
        (await rl.question(`${msg.promptAdminPages} [${adminPagesName}]: `)).trim() ||
        adminPagesName;
    }

    const r2Ans = boolFlags.has('--no-r2')
      ? 'n'
      : flags.has('--r2-bucket')
        ? 'y'
        : (await rl.question(msg.promptEnableR2)).trim().toLowerCase();
    const enableR2 = r2Ans === 'y' || r2Ans === 'yes';
    let r2BucketName = flags.get('--r2-bucket') ?? 'subflow-receipts';
    if (enableR2 && !flags.has('--r2-bucket')) {
      r2BucketName =
        (await rl.question(`${msg.promptR2Bucket} [${r2BucketName}]: `)).trim() || r2BucketName;
    }

    let telegramBotToken = flags.get('--bot-token') ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
    let appName = flags.get('--app-name') ?? 'SubFlow';
    let appTitle = flags.get('--app-title') ?? 'پنل مدیریت SubFlow';
    let usernamePrefix = flags.get('--prefix') ?? 'sf';
    let adminUsername = flags.get('--admin-user') ?? 'admin';
    let adminPassword = flags.get('--admin-pass') ?? '';
    let adminTelegramId = flags.get('--admin-tg-id') ?? '';
    let receiptArchiveChannelId = flags.get('--archive-channel') ?? '';

    if (setupMode === 'full-cli') {
      while (true) {
        if (!telegramBotToken) {
          telegramBotToken = (await rl.question(msg.promptBotToken)).trim();
        }
        try {
          const info = await validateTelegramBotToken(telegramBotToken);
          console.log(`  ✓ ${msg.botVerified} @${info.username} (${info.id})`);
          break;
        } catch (err) {
          console.error(`  ! ${msg.botInvalidRetry} (${err instanceof Error ? err.message : String(err)})`);
          telegramBotToken = '';
        }
      }

      appName = (await rl.question(`${msg.promptAppName} [${appName}]: `)).trim() || appName;
      appTitle = (await rl.question(`${msg.promptAppTitle} [${appTitle}]: `)).trim() || appTitle;
      usernamePrefix =
        (await rl.question(`${msg.promptPrefix} [${usernamePrefix}]: `)).trim() || usernamePrefix;
      adminUsername =
        (await rl.question(`${msg.promptAdminUser} [${adminUsername}]: `)).trim() || adminUsername;
      if (!adminPassword) {
        adminPassword = (await rl.question(`${msg.promptAdminPass}: `)).trim();
      }
      adminTelegramId =
        (await rl.question(`${msg.promptAdminTgId}: `)).trim() || adminTelegramId;
      receiptArchiveChannelId =
        (await rl.question(`${msg.promptArchiveChan}: `)).trim() || receiptArchiveChannelId;
    }

    let miniappDomain = flags.get('--miniapp-domain') ?? '';
    let panelDomain = flags.get('--panel-domain') ?? '';
    if (!miniappDomain && !flags.has('--public-url')) {
      const domAns = (await rl.question(msg.promptCustomDomains)).trim().toLowerCase();
      if (domAns === 'y' || domAns === 'yes') {
        miniappDomain = (await rl.question(msg.promptMiniDomain)).trim();
        panelDomain = (await rl.question(msg.promptPanelDomain)).trim();
      }
    }

    let fromVpsDbPath = flags.get('--from-vps-db');
    let receiptsDir = flags.get('--receipts-dir');
    if (setupMode === 'full-cli' && !fromVpsDbPath) {
      const migAns = (await rl.question(msg.promptMigrateVps)).trim().toLowerCase();
      if (migAns === 'y' || migAns === 'yes') {
        fromVpsDbPath = (await rl.question(msg.promptVpsDbPath)).trim() || undefined;
        if (fromVpsDbPath) {
          receiptsDir = (await rl.question(msg.promptReceiptsDir)).trim() || undefined;
        }
      }
    }

    return {
      lang,
      workspaceDir,
      repoUrl: flags.get('--repo') ?? DEFAULT_REPO_URL,
      branch: flags.get('--branch') ?? 'main',
      topology,
      setupMode,
      workerName,
      miniappPagesName,
      adminPagesName,
      enableR2,
      r2BucketName,
      appName,
      appTitle,
      usernamePrefix,
      telegramBotToken,
      adminUsername,
      adminPassword,
      adminTelegramId,
      receiptArchiveChannelId,
      adminAlertChannelId: flags.get('--alert-channel') ?? '',
      rootDomain: flags.get('--root-domain') ?? '',
      miniappDomain,
      panelDomain,
      publicUrl: flags.get('--public-url') ?? '',
      cfApiToken: flags.get('--cf-token') ?? process.env.CLOUDFLARE_API_TOKEN,
      cfAccountId: flags.get('--cf-account-id') ?? process.env.CLOUDFLARE_ACCOUNT_ID,
      fromVpsDbPath,
      receiptsDir,
      vpsEncryptionKey: flags.get('--vps-key'),
      skipBuild: boolFlags.has('--skip-build'),
      skipVerify: boolFlags.has('--skip-verify'),
      nonInteractive: false,
    };
  } finally {
    rl.close();
  }
}
