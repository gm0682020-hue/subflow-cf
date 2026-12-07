#!/usr/bin/env node
import readline from 'node:readline/promises';
import {
  SystemCommandRunner,
  detectSystemTools,
  tryAutoInstallPrerequisites,
} from './exec.js';
import { getMessages } from './i18n.js';
import { runInstallerWorkflow } from './install-runner.js';
import { collectInstallerPlan, parseInstallerCliArgs } from './wizard.js';

const VERSION = '1.1.1-cf.2';

function printHelp(): void {
  console.log(`subflow-cf-installer v${VERSION} — Automated Cloudflare Installer

USAGE:
  subflow-cf-installer [options]

OPTIONS:
  --non-interactive              Run headless without prompts
  --lang <fa|en>                 UI language (default: fa)
  --dir <path>                   Target directory for subflow-cf repo
  --mode <unified|split-pages>   Deployment mode (default: unified)
  --setup-mode <full-cli|web-setup>  Auto-apply secrets + webhook vs /setup wizard
  --worker-name <name>           Worker name (default: subflow)
  --miniapp-pages <name>         Pages Mini App name (default: subflow-miniapp)
  --admin-pages <name>           Pages Admin name (default: subflow-admin)
  --r2-bucket <name>             Enable R2 bucket with given name
  --no-r2                        Disable R2 creation
  --bot-token <token>            Telegram Bot Token
  --admin-user <user>            Initial admin username (default: admin)
  --admin-pass <pass>            Initial admin password (auto-generated if omitted)
  --admin-tg-id <id>             Admin Telegram numeric ID for /admin command
  --archive-channel <id>         Receipt archive Telegram channel ID
  --miniapp-domain <host>        Custom Mini App domain
  --panel-domain <host>          Custom Web Admin domain
  --public-url <url>             Canonical HTTPS public URL
  --cf-token <token>             Cloudflare API token (optional; else Wrangler login)
  --cf-account-id <id>           Cloudflare Account ID (optional)
  --from-vps-db <path>           Auto-convert & import VPS SQLite DB during install
  --receipts-dir <path>          VPS RECEIPTS_DIR for receipt image import
  --vps-key <secret>             Source VPS APP_ENCRYPTION_KEY (if different)
  --skip-build                   Skip npm run build
  --skip-verify                  Skip post-deploy HTTP probe
  --json                         Print JSON output on completion
  -h, --help                     Show help
  -v, --version                  Show version
`);
}

async function pauseIfInteractiveWindow(pause: boolean, lang: 'fa' | 'en'): Promise<void> {
  if (!pause || !process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question(getMessages(lang).pressEnterExit);
  } finally {
    rl.close();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  if (argv.includes('-v') || argv.includes('--version')) {
    console.log(VERSION);
    process.exit(0);
  }

  const { boolFlags, flags } = parseInstallerCliArgs(argv);
  const nonInteractive = boolFlags.has('--non-interactive');
  const shouldPause =
    !nonInteractive &&
    (boolFlags.has('--pause') || (process.platform === 'win32' && argv.length === 0));
  let lang: 'fa' | 'en' = flags.get('--lang') === 'en' ? 'en' : 'fa';

  try {
    // Pre-check system Node >= 22 + Git cleanly before wizard
    let tools = detectSystemTools();
    if (!tools.nodeBin || tools.nodeMajor < 22 || !tools.gitBin || !tools.npmBin) {
      const msg = getMessages(lang);
      const runner = new SystemCommandRunner();
      if (!nonInteractive && process.stdin.isTTY) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        try {
          const ans = (await rl.question(msg.missingToolPrompt)).trim().toLowerCase();
          if (ans === '' || ans === 'y' || ans === 'yes') {
            console.log(msg.installingTools);
            tools = await tryAutoInstallPrerequisites(tools, runner);
          }
        } finally {
          rl.close();
        }
      }
      if (!tools.nodeBin || tools.nodeMajor < 22 || !tools.gitBin || !tools.npmBin) {
        throw new Error(
          `Missing prerequisite(s): Node>=22 (${tools.nodeBin ?? 'missing'}), Git (${tools.gitBin ?? 'missing'}), npm (${tools.npmBin ?? 'missing'}). Install Node.js 22+ LTS and Git, then re-run.`,
        );
      }
    }

    const plan = await collectInstallerPlan(argv);
    lang = plan.lang;
    const result = await runInstallerWorkflow(plan);

    if (boolFlags.has('--json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const m = getMessages(lang);
      console.log('\n==========================================================');
      console.log(`  ✓ ${m.doneTitle}`);
      console.log('==========================================================');
      console.log(`${m.summaryWorkerUrl}:   ${result.workerUrl}`);
      console.log(`${m.summaryMiniappUrl}:  ${result.miniappUrl}`);
      console.log(`${m.summaryAdminUrl}:    ${result.adminUrl}`);
      if (result.setupUrl) {
        console.log(`${m.summarySetupUrl}:    ${result.setupUrl}`);
      }
      if (result.botUsername) {
        console.log(`${m.summaryBotUrl}:      https://t.me/${result.botUsername}`);
      }
      console.log(`${m.summaryAdminUser}:   ${result.adminUsername}`);
      console.log(`${m.summaryAdminPass}:   ${result.adminPassword}`);
      console.log(`${m.summaryCredFile}:    ${result.credentialsFilePath}`);
      if (result.warnings.length > 0) {
        console.log('\nWarnings:');
        for (const w of result.warnings) console.log(`  - ${w}`);
      }
    }
  } catch (err) {
    console.error(`\n[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    await pauseIfInteractiveWindow(shouldPause, lang);
    process.exit(1);
  }

  await pauseIfInteractiveWindow(shouldPause, lang);
}

void main();
