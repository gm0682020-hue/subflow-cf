import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner } from './exec.js';
import type { GeneratedSecrets, InstallerPlan } from './types.js';

export interface CloudflareIdentity {
  accountId: string;
  accountName: string;
}

export interface TelegramBotInfo {
  id: number;
  username: string;
  firstName: string;
}

const VALID_CF_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function assertValidCloudflareName(name: string, label: string): string {
  const cleaned = name.trim().toLowerCase();
  if (!VALID_CF_NAME.test(cleaned)) {
    throw new Error(
      `Invalid ${label} "${name}". Use 1-63 lowercase letters, numbers, and hyphens.`,
    );
  }
  return cleaned;
}

export function stripJsonComments(raw: string): string {
  // Remove // line comments (not inside strings) and /* ... */ block comments
  let out = '';
  let inStr = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

export function parseWhoamiOutput(output: string): CloudflareIdentity | null {
  // Match table lines like: │ My Account │ 1234567890abcdef1234567890abcdef │
  const tableMatch = output.match(/[│|]\s*([^│|\r\n]+?)\s*[│|]\s*([0-9a-f]{32})\s*[│|]/i);
  if (tableMatch) {
    return {
      accountName: tableMatch[1]!.trim(),
      accountId: tableMatch[2]!.trim().toLowerCase(),
    };
  }
  const idMatch = output.match(/\b([0-9a-f]{32})\b/i);
  if (idMatch) {
    return {
      accountName: 'Cloudflare Account',
      accountId: idMatch[1]!.toLowerCase(),
    };
  }
  return null;
}

export function parseWorkersDevUrl(output: string): string | null {
  const m = output.match(/https:\/\/[A-Za-z0-9.-]+\.workers\.dev/i);
  return m ? m[0].replace(/\/+$/, '') : null;
}

export function generateSecretsBundle(): GeneratedSecrets {
  const genPassChars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
  let autoAdminPass = '';
  const bytes = crypto.randomBytes(16);
  for (let i = 0; i < 16; i++) {
    autoAdminPass += genPassChars[bytes[i]! % genPassChars.length];
  }
  void autoAdminPass;

  return {
    SETUP_BOOTSTRAP_TOKEN: crypto.randomBytes(32).toString('hex'),
    WEBHOOK_PATH_SECRET: crypto.randomBytes(16).toString('hex'),
    TELEGRAM_WEBHOOK_SECRET: crypto.randomBytes(24).toString('hex'),
    MINIAPP_JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ADMIN_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    APP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    BACKUP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  };
}

export function generateRandomAdminPassword(length = 16): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#%';
  const raw = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[raw[i]! % alphabet.length];
  }
  return out;
}

export function resolveWranglerJs(workspaceDir: string): string {
  const p = path.join(workspaceDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!fs.existsSync(p)) {
    throw new Error(`Wrangler CLI not found at ${p}. Run npm ci inside ${workspaceDir}.`);
  }
  return p;
}

export function buildWorkerInstallerConfig(opts: {
  workspaceDir: string;
  plan: InstallerPlan;
}): string {
  const srcPath = path.join(opts.workspaceDir, 'packages', 'worker', 'wrangler.jsonc');
  const raw = fs.readFileSync(srcPath, 'utf8');
  const parsed = JSON.parse(stripJsonComments(raw)) as Record<string, unknown>;

  parsed.name = opts.plan.workerName;
  parsed.vars = {
    ...(typeof parsed.vars === 'object' && parsed.vars ? (parsed.vars as Record<string, string>) : {}),
    CLOUDFLARE_DEPLOYMENT: '1',
    ALLOW_SETUP: opts.plan.setupMode === 'web-setup' ? 'true' : 'false',
    SETUP_ENABLED: opts.plan.setupMode === 'web-setup' ? 'true' : 'false',
    TRUST_PROXY: 'true',
  };

  if (opts.plan.enableR2 && opts.plan.r2BucketName) {
    parsed.r2_buckets = [
      {
        binding: 'RECEIPTS_BUCKET',
        bucket_name: opts.plan.r2BucketName,
      },
    ];
  }

  const outPath = path.join(opts.workspaceDir, 'packages', 'worker', '.wrangler.installer.jsonc');
  fs.writeFileSync(outPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  return outPath;
}

export function applyTempPagesBackendService(opts: {
  workspaceDir: string;
  pkgSubdir: 'web-miniapp' | 'web-admin';
  projectName: string;
  workerName: string;
}): () => void {
  const pkgDir = path.join(opts.workspaceDir, 'packages', opts.pkgSubdir);
  const cfgPath = path.join(pkgDir, 'wrangler.jsonc');
  const originalRaw = fs.readFileSync(cfgPath, 'utf8');
  const parsed = JSON.parse(stripJsonComments(originalRaw)) as Record<string, unknown>;

  if (opts.projectName === parsed.name && opts.workerName === 'subflow') {
    return () => {};
  }

  parsed.name = opts.projectName;
  parsed.services = [
    {
      binding: 'BACKEND',
      service: opts.workerName,
    },
  ];
  fs.writeFileSync(cfgPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');

  return () => {
    try {
      fs.writeFileSync(cfgPath, originalRaw, 'utf8');
    } catch {
      // ignore restore failure
    }
  };
}

export async function validateTelegramBotToken(
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramBotInfo> {
  const trimmed = token.trim();
  if (!/^\d{6,14}:[A-Za-z0-9_-]{25,}$/.test(trimmed)) {
    throw new Error('Bot token format looks invalid (expected 123456789:ABC...).');
  }
  const res = await fetchFn(`https://api.telegram.org/bot${trimmed}/getMe`, {
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    description?: string;
    result?: { id?: number; username?: string; first_name?: string };
  } | null;

  if (!res.ok || !body?.ok || !body.result?.id || !body.result.username) {
    throw new Error(body?.description || `Telegram API returned HTTP ${res.status}`);
  }

  return {
    id: body.result.id,
    username: body.result.username,
    firstName: body.result.first_name ?? body.result.username,
  };
}

export async function registerAndVerifyWebhook(opts: {
  botToken: string;
  webhookUrl: string;
  secretToken: string;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; pendingUpdates: number }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const setRes = await fetchFn(`https://api.telegram.org/bot${opts.botToken}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: opts.webhookUrl,
      secret_token: opts.secretToken,
      drop_pending_updates: false,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const setBody = (await setRes.json().catch(() => null)) as {
    ok?: boolean;
    description?: string;
  } | null;
  if (!setRes.ok || !setBody?.ok) {
    throw new Error(`Telegram setWebhook failed: ${setBody?.description ?? setRes.status}`);
  }

  const infoRes = await fetchFn(`https://api.telegram.org/bot${opts.botToken}/getWebhookInfo`, {
    signal: AbortSignal.timeout(10_000),
  });
  const infoBody = (await infoRes.json().catch(() => null)) as {
    ok?: boolean;
    result?: { url?: string; pending_update_count?: number };
  } | null;
  if (!infoRes.ok || !infoBody?.ok || infoBody.result?.url !== opts.webhookUrl) {
    throw new Error(
      `Webhook verification mismatch: expected ${opts.webhookUrl}, got ${infoBody?.result?.url ?? 'none'}`,
    );
  }

  return {
    ok: true,
    pendingUpdates: Number(infoBody.result?.pending_update_count ?? 0),
  };
}

export async function ensureCloudflareAuth(opts: {
  nodeBin: string;
  wranglerJs: string;
  workspaceDir: string;
  cfEnv: Record<string, string | undefined>;
  runner: CommandRunner;
  onOpeningLogin?: () => void;
}): Promise<CloudflareIdentity> {
  let who = await opts.runner.exec(opts.nodeBin, [opts.wranglerJs, 'whoami'], {
    cwd: opts.workspaceDir,
    env: opts.cfEnv,
  });
  let identity = who.exitCode === 0 ? parseWhoamiOutput(`${who.stdout}\n${who.stderr}`) : null;

  if (!identity) {
    opts.onOpeningLogin?.();
    const loginRes = await opts.runner.exec(opts.nodeBin, [opts.wranglerJs, 'login'], {
      cwd: opts.workspaceDir,
      env: opts.cfEnv,
      stream: true,
    });
    if (loginRes.exitCode !== 0) {
      throw new Error('Cloudflare Wrangler login failed or was cancelled.');
    }
    who = await opts.runner.exec(opts.nodeBin, [opts.wranglerJs, 'whoami'], {
      cwd: opts.workspaceDir,
      env: opts.cfEnv,
    });
    identity = who.exitCode === 0 ? parseWhoamiOutput(`${who.stdout}\n${who.stderr}`) : null;
  }

  if (!identity) {
    throw new Error(
      'Unable to detect Cloudflare account ID from wrangler whoami. Try setting CLOUDFLARE_API_TOKEN & CLOUDFLARE_ACCOUNT_ID.',
    );
  }
  return identity;
}

export async function ensureR2Bucket(opts: {
  nodeBin: string;
  wranglerJs: string;
  workspaceDir: string;
  bucketName: string;
  cfEnv: Record<string, string | undefined>;
  runner: CommandRunner;
}): Promise<void> {
  const res = await opts.runner.exec(
    opts.nodeBin,
    [opts.wranglerJs, 'r2', 'bucket', 'create', opts.bucketName],
    {
      cwd: opts.workspaceDir,
      env: opts.cfEnv,
    },
  );
  if (res.exitCode === 0) return;
  const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
  if (combined.includes('already exists') || combined.includes('already own')) {
    return;
  }
  throw new Error(`Failed to create R2 bucket "${opts.bucketName}": ${res.stderr || res.stdout}`);
}

export async function ensurePagesProject(opts: {
  nodeBin: string;
  wranglerJs: string;
  workspaceDir: string;
  projectName: string;
  cfEnv: Record<string, string | undefined>;
  runner: CommandRunner;
}): Promise<void> {
  const res = await opts.runner.exec(
    opts.nodeBin,
    [opts.wranglerJs, 'pages', 'project', 'create', opts.projectName, '--production-branch=main'],
    {
      cwd: opts.workspaceDir,
      env: opts.cfEnv,
    },
  );
  if (res.exitCode === 0) return;
  const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
  if (combined.includes('already exists') || combined.includes('a project with that name')) {
    return;
  }
  throw new Error(`Failed to create Pages project "${opts.projectName}": ${res.stderr || res.stdout}`);
}

export async function pushSecretsBulk(opts: {
  nodeBin: string;
  wranglerJs: string;
  workspaceDir: string;
  configPath: string;
  secrets: Record<string, string>;
  cfEnv: Record<string, string | undefined>;
  runner: CommandRunner;
}): Promise<void> {
  const filtered: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.secrets)) {
    if (v !== undefined && String(v).trim() !== '') {
      filtered[k] = String(v);
    }
  }
  const res = await opts.runner.exec(
    opts.nodeBin,
    [opts.wranglerJs, 'secret', 'bulk', '--config', opts.configPath],
    {
      cwd: opts.workspaceDir,
      env: opts.cfEnv,
      stdin: JSON.stringify(filtered),
    },
  );
  if (res.exitCode !== 0) {
    throw new Error(`wrangler secret bulk failed (${res.exitCode}): ${res.stderr || res.stdout}`);
  }
}
