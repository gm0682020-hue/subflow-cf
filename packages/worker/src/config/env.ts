import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  TRUST_PROXY: z
    .string()
    .optional()
    .default('true')
    .transform((v) => !['0', 'false', 'no', 'off'].includes(v.trim().toLowerCase())),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_FILE: z.string().trim().optional().default(''),
  APP_NAME: z.string().trim().min(1).default('SubFlow'),
  APP_TITLE: z.string().trim().min(1).default('SubFlow Admin Panel'),
  USERNAME_PREFIX: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9]{1,8}$/)
    .default('sf'),
  DEFAULT_LOCALE: z.string().trim().min(2).default('fa-IR'),
  TIMEZONE: z.string().trim().min(1).default('Asia/Tehran'),
  SUPPORT_CONTACT: z.string().trim().optional().default(''),
  ROOT_DOMAIN: z.string().trim().min(1).default('localhost'),
  MINIAPP_DOMAIN: z.string().trim().min(1).default('localhost'),
  PANEL_DOMAIN: z.string().trim().min(1).default('localhost'),
  PUBLIC_URL: z.string().trim().optional().default(''),
  SERVE_STATIC_FRONTENDS: z.enum(['auto', 'true', 'false']).default('auto'),
  DATABASE_PATH: z.string().trim().optional().default('durable-object://SUBFLOW_CORE'),
  RECEIPTS_DIR: z.string().trim().optional().default('durable-sqlite://receipt_blobs'),
  BACKUP_DIR: z.string().trim().optional().default('durable-sqlite://backup_snapshots'),
  BACKUP_STATUS_FILE: z.string().trim().optional().default(''),
  SETUP_LOCK_FILE: z.string().trim().optional().default(''),
  SETUP_TOKEN_FILE: z.string().trim().optional().default(''),
  SETUP_BOOTSTRAP_TOKEN: z.string().trim().optional().default(''),
  ALLOW_SETUP: z
    .string()
    .optional()
    .default('true')
    .transform((v) => ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())),
  TELEGRAM_BOT_TOKEN: z.string().trim().min(10, 'TELEGRAM_BOT_TOKEN is required'),
  TELEGRAM_WEBHOOK_SECRET: z
    .string()
    .trim()
    .min(16, 'TELEGRAM_WEBHOOK_SECRET must be at least 16 chars'),
  WEBHOOK_PATH_SECRET: z
    .string()
    .trim()
    .min(16, 'WEBHOOK_PATH_SECRET must be at least 16 chars'),
  MINIAPP_JWT_SECRET: z
    .string()
    .trim()
    .min(32, 'MINIAPP_JWT_SECRET must be at least 32 chars'),
  ADMIN_SESSION_SECRET: z
    .string()
    .trim()
    .min(32, 'ADMIN_SESSION_SECRET must be at least 32 chars'),
  APP_ENCRYPTION_KEY: z
    .string()
    .trim()
    .min(32, 'APP_ENCRYPTION_KEY must be at least 32 chars'),
  BACKUP_ENCRYPTION_KEY: z.string().trim().optional().default(''),
  BOOTSTRAP_ADMIN_USERNAME: z.string().trim().optional().default(''),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().trim().optional().default(''),
  BOOTSTRAP_ADMIN_TELEGRAM_ID: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && /^\d+$/.test(v) ? Number(v) : undefined)),
  ADMIN_IDS: z.string().trim().optional().default(''),
  SOLIDLAYER_BASE_URL: z.string().trim().optional().default(''),
  SOLIDLAYER_API_KEY: z.string().trim().optional().default(''),
  PASARGAD_BASE_URL: z.string().trim().optional().default(''),
  PASARGAD_API_KEY: z.string().trim().optional().default(''),
  SANAEI_BASE_URL: z.string().trim().optional().default(''),
  SANAEI_API_KEY: z.string().trim().optional().default(''),
  SANAEI_USERNAME: z.string().trim().optional().default(''),
  SANAEI_PASSWORD: z.string().trim().optional().default(''),
  SANAEI_SUB_BASE_URL: z.string().trim().optional().default(''),
  RECEIPT_ARCHIVE_CHANNEL_ID: z.string().trim().optional().default(''),
  ADMIN_ALERT_CHANNEL_ID: z.string().trim().optional().default(''),
  UPDATE_GITHUB_REPO: z.string().trim().optional().default(''),
  ALLOW_LOOPBACK_PANELS: z
    .string()
    .optional()
    .default('false')
    .transform((v) => ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())),
  ALLOW_EXTERNAL_HEALTH_PROBE: z
    .string()
    .optional()
    .default('false')
    .transform((v) => ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())),
});

export type AppEnv = z.infer<typeof envSchema>;

export const PERSISTED_ENV_STORAGE_KEY = 'subflow:persisted_env:v1';
export const SETUP_STATE_STORAGE_KEY = 'subflow:setup_state:v1';

export function extractRawEnvRecord(
  workerEnv: unknown,
  persistedOverrides: Record<string, string> | null = null,
  requestOrigin?: string,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  if (workerEnv && typeof workerEnv === 'object') {
    for (const [k, v] of Object.entries(workerEnv as Record<string, unknown>)) {
      if (typeof v === 'string') {
        out[k] = v;
      }
    }
  }
  if (persistedOverrides) {
    for (const [k, v] of Object.entries(persistedOverrides)) {
      if (!out[k] && typeof v === 'string' && v.trim() !== '') {
        out[k] = v;
      }
    }
  }
  if (requestOrigin) {
    try {
      const u = new URL(requestOrigin);
      if (!out.PUBLIC_URL) out.PUBLIC_URL = u.origin;
      if (!out.ROOT_DOMAIN) out.ROOT_DOMAIN = u.hostname;
      if (!out.MINIAPP_DOMAIN) out.MINIAPP_DOMAIN = u.hostname;
      if (!out.PANEL_DOMAIN) out.PANEL_DOMAIN = u.hostname;
    } catch {
      // Ignore malformed requestOrigin
    }
  }
  return out;
}

export function loadEnv(rawEnv: Record<string, string | undefined> = {}): AppEnv {
  return envSchema.parse(rawEnv);
}

export function tryLoadEnv(
  rawEnv: Record<string, string | undefined> = {},
): { ok: true; env: AppEnv } | { ok: false; missingKeys: string[]; error: string } {
  const res = envSchema.safeParse(rawEnv);
  if (res.success) {
    return { ok: true, env: res.data };
  }
  const missingKeys = Array.from(
    new Set(
      res.error.issues
        .map((issue) => String(issue.path[0] ?? ''))
        .filter((k) => k.length > 0),
    ),
  );
  return {
    ok: false,
    missingKeys,
    error: res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
  };
}

export function parseAdminIdsList(raw: string): number[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
}
