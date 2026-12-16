import path from 'node:path';

export const BACKUP_FORMAT = 'subflow-cf-backup-v1' as const;
export const VPS_SCHEMA_VERSION = '0016';
export const CF_SCHEMA_VERSION = '0016';
export const CF_ONLY_MIGRATION_TAGS = ['0014_cloudflare_storage'] as const;

export const CORE_SHARED_TABLES = [
  'users',
  'admin_users',
  'admin_sessions',
  'admin_login_attempts',
  'settings',
  'provider_instances',
  'products',
  'product_variants',
  'bank_cards',
  'orders',
  'receipts',
  'receipt_admin_messages',
  'wallet_transactions',
  'subscriptions',
  'free_trials',
  'audit_logs',
  'processed_telegram_updates',
  'health_snapshots',
  'system_incidents',
  'telegram_admins',
  'system_logs',
  'promo_codes',
  'promo_redemptions',
  'campaigns',
  'user_messages',
] as const;

export const CLOUDFLARE_ONLY_TABLES = [
  'receipt_blobs',
  'backup_snapshots',
  'admin_totp_challenges',
] as const;

export const CLOUDFLARE_BACKUP_TABLES = [
  ...CORE_SHARED_TABLES,
  'receipt_blobs',
] as const;

export const AUTOINCREMENT_TABLES = [
  'admin_users',
  'admin_login_attempts',
  'provider_instances',
  'products',
  'product_variants',
  'bank_cards',
  'orders',
  'receipts',
  'receipt_admin_messages',
  'wallet_transactions',
  'subscriptions',
  'free_trials',
  'audit_logs',
  'health_snapshots',
  'system_incidents',
  'telegram_admins',
  'system_logs',
  'promo_codes',
  'promo_redemptions',
  'campaigns',
  'user_messages',
] as const;

export type ArchitectureKind = 'vps-sqlite' | 'cloudflare-do-sqlite' | 'portable';

export interface CloudflareBackupEnvelope {
  format: typeof BACKUP_FORMAT;
  schemaVersion: string;
  architecture?: ArchitectureKind;
  createdAt: number;
  sequences?: Record<string, number>;
  tables: Record<string, Record<string, unknown>[]>;
  compat?: {
    sourceApp?: string;
    sourceFormat?: string;
    receiptBlobCount?: number;
    missingReceiptKeys?: string[];
    pbkdf2AdminUsernames?: string[];
    reencrypted?: boolean;
  };
}

export const SQLITE_SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;

export function hasDangerousKeys(obj: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
    Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
    Object.prototype.hasOwnProperty.call(obj, 'prototype')
  );
}

export function serializeValueForJson(val: unknown): unknown {
  if (val instanceof ArrayBuffer) {
    return { __cf_blob_b64__: Buffer.from(val).toString('base64') };
  }
  if (ArrayBuffer.isView(val)) {
    return {
      __cf_blob_b64__: Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('base64'),
    };
  }
  return val;
}

export function hydrateValueFromJson(val: unknown): unknown {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>;
    if (typeof rec.__cf_blob_b64__ === 'string' && Object.keys(rec).length === 1) {
      return Buffer.from(rec.__cf_blob_b64__, 'base64');
    }
  }
  return val;
}

export function detectImageExtension(buf: Uint8Array): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

export function extToMime(ext: 'jpg' | 'png' | 'webp'): string {
  switch (ext) {
    case 'jpg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
  }
}

export function normalizeReceiptFileKey(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  const cleaned = rawPath.replace(/\\/g, '/').trim();
  if (!cleaned) return null;
  const base = path.posix.basename(cleaned);
  if (!base || base === '.' || base === '..' || base.includes('..')) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,120}$/.test(base)) return null;
  return base;
}

export function isLoopbackOrPrivateUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '127.0.0.1' ||
      host.startsWith('127.') ||
      host === '::1' ||
      host === '0.0.0.0'
    ) {
      return true;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
        return true;
      }
      if (a === 100 && b >= 64 && b <= 127) {
        return true;
      }
    }
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function rewriteUrlWithMap(rawUrl: string, map?: Record<string, string>): string {
  if (!map || !rawUrl) return rawUrl;
  const trimmed = rawUrl.trim();
  const normalized = trimmed.replace(/\/+$/, '');
  for (const [fromRaw, toRaw] of Object.entries(map)) {
    const fromNorm = fromRaw.trim().replace(/\/+$/, '');
    if (!fromNorm) continue;
    if (normalized === fromNorm) {
      return toRaw.trim().replace(/\/+$/, '');
    }
    if (trimmed.startsWith(fromNorm)) {
      return `${toRaw.trim().replace(/\/+$/, '')}${trimmed.slice(fromNorm.length)}`;
    }
  }
  return rawUrl;
}
