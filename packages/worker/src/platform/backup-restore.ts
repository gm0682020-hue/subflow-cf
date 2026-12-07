import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { desc, eq } from 'drizzle-orm';
import { backupSnapshots } from '../db/cloudflare-schema.js';
import type { AppDatabase, SqliteClient } from '../db/durable-sqlite-adapter.js';

/**
 * Ordered parent-before-child so foreign-key integrity passes during full atomic restore.
 */
export const BACKUP_TABLE_ORDER = [
  'users',
  'admin_users',
  'admin_sessions',
  'admin_login_attempts',
  'settings',
  'panels',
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
  'promo_codes',
  'promo_redemptions',
  'broadcast_campaigns',
  'assurance_tasks',
  'system_logs',
  'user_messages',
  'receipt_blobs',
] as const;

export const BACKUP_FORMAT = 'subflow-cf-backup-v1';
export const MAX_RESTORE_UPLOAD_BYTES = 25 * 1024 * 1024;
export const LAST_BACKUP_META_KEY = 'subflow:last_backup_meta:v1';
export const STAGED_RESTORE_KEY_PREFIX = 'subflow:restore_staged:';

export interface BackupMetaSummary {
  id: string;
  filename: string;
  format: string;
  sizeBytes: number;
  sha256: string;
  tablesCount: number;
  totalRows: number;
  createdAt: number;
  note: string | null;
}

export interface BackupEnvelope {
  format: typeof BACKUP_FORMAT;
  schemaVersion: string;
  createdAt: number;
  tables: Record<string, Record<string, unknown>[]>;
}

export interface StagedRestorePreview {
  token: string;
  format: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  totalRows: number;
  tableCounts: Record<string, number>;
  createdAt: number;
  expiresAt: number;
}

const SQLITE_NAME_SAFE = /^[a-z_][a-z0-9_]*$/;

function hasDangerousKeys(obj: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
    Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
    Object.prototype.hasOwnProperty.call(obj, 'prototype')
  );
}

function serializeValueForJson(val: unknown): unknown {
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

function hydrateValueFromJson(val: unknown): unknown {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>;
    if (typeof rec.__cf_blob_b64__ === 'string' && Object.keys(rec).length === 1) {
      return Buffer.from(rec.__cf_blob_b64__, 'base64');
    }
  }
  return val;
}

export class CloudflareBackupService {
  constructor(
    private readonly sqlite: SqliteClient,
    private readonly db: AppDatabase,
    private readonly storage: DurableObjectStorage,
    private readonly bucket?: R2Bucket
  ) {}

  exportJsonEnvelope(): { envelope: BackupEnvelope; totalRows: number } {
    return this.sqlite.transaction(() => {
      const existingTables = new Set(
        this.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all<{ name: string }>()
          .map((r) => r.name)
      );

      const tables: Record<string, Record<string, unknown>[]> = {};
      let totalRows = 0;

      for (const tableName of BACKUP_TABLE_ORDER) {
        if (!existingTables.has(tableName) || !SQLITE_NAME_SAFE.test(tableName)) continue;
        const rows = this.sqlite
          .prepare(`SELECT * FROM "${tableName}"`)
          .all<Record<string, unknown>>();
        tables[tableName] = rows.map((row) => {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) {
            out[k] = serializeValueForJson(v);
          }
          return out;
        });
        totalRows += rows.length;
      }

      return {
        envelope: {
          format: BACKUP_FORMAT,
          schemaVersion: '0014',
          createdAt: Date.now(),
          tables,
        },
        totalRows,
      };
    });
  }

  async createSnapshot(note: string | null = 'manual', persistSnapshot = true): Promise<{
    meta: BackupMetaSummary;
    gzipBytes: Buffer;
  }> {
    const { envelope, totalRows } = this.exportJsonEnvelope();
    const jsonStr = JSON.stringify(envelope);
    const gzipBytes = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 6 });
    const sha256 = crypto.createHash('sha256').update(gzipBytes).digest('hex');
    const now = envelope.createdAt;
    const id = `bk-${now}-${sha256.slice(0, 8)}`;
    const filename = `subflow-backup-${new Date(now).toISOString().replace(/[:.]/g, '-')}.subflow.json.gz`;
    const tablesCount = Object.keys(envelope.tables).length;

    const meta: BackupMetaSummary = {
      id,
      filename,
      format: BACKUP_FORMAT,
      sizeBytes: gzipBytes.byteLength,
      sha256,
      tablesCount,
      totalRows,
      createdAt: now,
      note,
    };

    if (persistSnapshot) {
      this.sqlite.transaction(() => {
        this.db
          .insert(backupSnapshots)
          .values({
            id,
            format: BACKUP_FORMAT,
            sizeBytes: gzipBytes.byteLength,
            sha256,
            tablesCount,
            data: gzipBytes,
            note,
            createdAt: now,
          })
          .run();

        // Keep at most 5 recent snapshots inside DO SQLite to stay comfortably within quota
        const rows = this.db
          .select({ id: backupSnapshots.id })
          .from(backupSnapshots)
          .orderBy(desc(backupSnapshots.createdAt))
          .all();
        for (const stale of rows.slice(5)) {
          this.db.delete(backupSnapshots).where(eq(backupSnapshots.id, stale.id)).run();
        }
      });

      if (this.bucket) {
        await this.bucket
          .put(`backups/${filename}`, new Uint8Array(gzipBytes), {
            httpMetadata: { contentType: 'application/gzip' },
            customMetadata: { sha256, totalRows: String(totalRows) },
          })
          .catch(() => {});
      }

      await this.storage.put(LAST_BACKUP_META_KEY, meta);
    }

    return { meta, gzipBytes };
  }

  getLatestSnapshotBytes(id?: string): { meta: BackupMetaSummary; gzipBytes: Uint8Array } | null {
    const row = id
      ? this.db.select().from(backupSnapshots).where(eq(backupSnapshots.id, id)).get()
      : this.db
          .select()
          .from(backupSnapshots)
          .orderBy(desc(backupSnapshots.createdAt))
          .limit(1)
          .get();

    if (!row) return null;
    const gzipBytes = new Uint8Array(row.data);
    return {
      meta: {
        id: row.id,
        filename: `subflow-backup-${row.id}.subflow.json.gz`,
        format: row.format,
        sizeBytes: row.sizeBytes,
        sha256: row.sha256,
        tablesCount: row.tablesCount,
        totalRows: 0,
        createdAt: row.createdAt,
        note: row.note ?? null,
      },
      gzipBytes,
    };
  }

  listSnapshots(): BackupMetaSummary[] {
    return this.db
      .select({
        id: backupSnapshots.id,
        format: backupSnapshots.format,
        sizeBytes: backupSnapshots.sizeBytes,
        sha256: backupSnapshots.sha256,
        tablesCount: backupSnapshots.tablesCount,
        note: backupSnapshots.note,
        createdAt: backupSnapshots.createdAt,
      })
      .from(backupSnapshots)
      .orderBy(desc(backupSnapshots.createdAt))
      .limit(10)
      .all()
      .map((r) => ({
        id: r.id,
        filename: `subflow-backup-${r.id}.subflow.json.gz`,
        format: r.format,
        sizeBytes: r.sizeBytes,
        sha256: r.sha256,
        tablesCount: r.tablesCount,
        totalRows: 0,
        createdAt: r.createdAt,
        note: r.note ?? null,
      }));
  }

  async getLastBackupMeta(): Promise<BackupMetaSummary | null> {
    return (await this.storage.get<BackupMetaSummary>(LAST_BACKUP_META_KEY)) ?? null;
  }

  parseBackupBytes(rawBytes: Uint8Array): BackupEnvelope {
    if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_RESTORE_UPLOAD_BYTES) {
      throw new Error('اندازه فایل بکاپ نامعتبر یا بیش از حد مجاز است.');
    }

    // Detect legacy raw SQLite file magic ("SQLite format 3\0")
    const headerAscii = Buffer.from(rawBytes.subarray(0, 16)).toString('ascii');
    if (headerAscii.startsWith('SQLite format 3')) {
      throw new Error(
        'در محیط Cloudflare Worker بازیابی مستقیم فایل باینری SQLite پشتیبانی نمی‌شود؛ لطفاً خروجی .subflow.json.gz تهیه و بازیابی کنید.'
      );
    }

    let text: string;
    const isGzip = rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
    try {
      const decoded = isGzip ? zlib.gunzipSync(rawBytes) : Buffer.from(rawBytes);
      text = decoded.toString('utf8');
    } catch {
      throw new Error('فایل بکاپ معتبر نیست یا قابل بازگشایی (gunzip) نبود.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('ساختار JSON فایل بکاپ نامعتبر است.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('فرمت فایل بکاپ نامعتبر است.');
    }
    const obj = parsed as Record<string, unknown>;
    if (hasDangerousKeys(obj) || obj.format !== BACKUP_FORMAT) {
      throw new Error(`فرمت بکاپ باید ${BACKUP_FORMAT} باشد.`);
    }
    if (!obj.tables || typeof obj.tables !== 'object' || Array.isArray(obj.tables)) {
      throw new Error('بخش tables در فایل بکاپ یافت نشد.');
    }

    return obj as unknown as BackupEnvelope;
  }

  async stageRestore(rawBytes: Uint8Array, filename: string): Promise<StagedRestorePreview> {
    const envelope = this.parseBackupBytes(rawBytes);
    const sha256 = crypto.createHash('sha256').update(rawBytes).digest('hex');
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const expiresAt = now + 15 * 60_000;

    const tableCounts: Record<string, number> = {};
    let totalRows = 0;
    for (const tableName of BACKUP_TABLE_ORDER) {
      const rows = envelope.tables[tableName];
      if (!Array.isArray(rows)) continue;
      tableCounts[tableName] = rows.length;
      totalRows += rows.length;
    }

    const preview: StagedRestorePreview = {
      token,
      format: envelope.format,
      filename,
      sizeBytes: rawBytes.byteLength,
      sha256,
      totalRows,
      tableCounts,
      createdAt: now,
      expiresAt,
    };

    const rawCopy =
      rawBytes[0] === 0x1f && rawBytes[1] === 0x8b
        ? Buffer.from(rawBytes)
        : zlib.gzipSync(Buffer.from(rawBytes));

    await this.storage.put(`${STAGED_RESTORE_KEY_PREFIX}${token}`, {
      preview,
      gzipBase64: rawCopy.toString('base64'),
    });

    return preview;
  }

  async commitRestore(token: string): Promise<{
    restoredTables: number;
    restoredRows: number;
    preRestoreBackupId: string;
  }> {
    const entry = await this.storage.get<{
      preview: StagedRestorePreview;
      gzipBase64: string;
    }>(`${STAGED_RESTORE_KEY_PREFIX}${token}`);

    if (!entry || entry.preview.expiresAt < Date.now()) {
      await this.storage.delete(`${STAGED_RESTORE_KEY_PREFIX}${token}`);
      throw new Error('توکن بازیابی یافت نشد یا منقضی شده است.');
    }

    const envelope = this.parseBackupBytes(Buffer.from(entry.gzipBase64, 'base64'));
    const preSnap = await this.createSnapshot('pre-restore-safety', true);

    let restoredTables = 0;
    let restoredRows = 0;

    this.sqlite.transaction(() => {
      const existingTables = new Set(
        this.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all<{ name: string }>()
          .map((r) => r.name)
      );

      // Delete child tables in reverse order before parent tables (respecting foreign keys)
      // Note: audit_logs has an immutability trigger (`trg_audit_logs_no_delete`). Drop/recreate only if audit_logs is restored.
      const hasAuditRestore = Array.isArray(envelope.tables.audit_logs);
      if (hasAuditRestore) {
        this.sqlite.exec('DROP TRIGGER IF EXISTS trg_audit_logs_no_update');
        this.sqlite.exec('DROP TRIGGER IF EXISTS trg_audit_logs_no_delete');
      }

      try {
        for (const tableName of [...BACKUP_TABLE_ORDER].reverse()) {
          if (!existingTables.has(tableName) || !SQLITE_NAME_SAFE.test(tableName)) continue;
          if (!Array.isArray(envelope.tables[tableName])) continue;
          this.sqlite.exec(`DELETE FROM "${tableName}"`);
        }

        for (const tableName of BACKUP_TABLE_ORDER) {
          if (!existingTables.has(tableName) || !SQLITE_NAME_SAFE.test(tableName)) continue;
          const rows = envelope.tables[tableName];
          if (!Array.isArray(rows)) continue;

          restoredTables++;
          if (rows.length === 0) continue;

          const colRows = this.sqlite
            .prepare(`PRAGMA table_info("${tableName}")`)
            .all<{ name: string }>();
          const validCols = new Set(colRows.map((c) => c.name));

          for (const row of rows) {
            if (!row || typeof row !== 'object' || Array.isArray(row) || hasDangerousKeys(row)) {
              throw new Error(`ردیف نامعتبر در جدول ${tableName}`);
            }
            const cols = Object.keys(row).filter(
              (c) => SQLITE_NAME_SAFE.test(c) && validCols.has(c)
            );
            if (cols.length === 0) continue;

            const placeholders = cols.map(() => '?').join(', ');
            const colSql = cols.map((c) => `"${c}"`).join(', ');
            const vals = cols.map((c) => hydrateValueFromJson(row[c]));
            this.sqlite
              .prepare(`INSERT INTO "${tableName}" (${colSql}) VALUES (${placeholders})`)
              .run(...vals);
            restoredRows++;
          }
        }
      } finally {
        if (hasAuditRestore) {
          this.sqlite.exec(`
            CREATE TRIGGER IF NOT EXISTS "trg_audit_logs_no_update" BEFORE UPDATE ON "audit_logs"
            BEGIN
              SELECT RAISE(ABORT, 'audit_logs is immutable');
            END
          `);
          this.sqlite.exec(`
            CREATE TRIGGER IF NOT EXISTS "trg_audit_logs_no_delete" BEFORE DELETE ON "audit_logs"
            BEGIN
              SELECT RAISE(ABORT, 'audit_logs is immutable');
            END
          `);
        }
      }
    });

    await this.storage.delete(`${STAGED_RESTORE_KEY_PREFIX}${token}`);

    return {
      restoredTables,
      restoredRows,
      preRestoreBackupId: preSnap.meta.id,
    };
  }

  async cancelRestore(token: string): Promise<void> {
    await this.storage.delete(`${STAGED_RESTORE_KEY_PREFIX}${token}`);
  }
}
