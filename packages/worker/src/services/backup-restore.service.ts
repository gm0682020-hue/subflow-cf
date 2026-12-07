import type { AppDatabase, SqliteClient } from '../db/durable-sqlite-adapter.js';
import { auditLogs } from '../db/schema.js';
import { CloudflareBackupService } from '../platform/backup-restore.js';
import { logger } from '../core/logging/logger.js';

export interface RestorableBackupEntry {
  name: string;
  fullPath: string;
  category: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual';
  sizeBytes: number;
  modifiedAtMs: number;
  restorable: boolean;
  reason?: string;
}

export interface BackupRestoreResult {
  ok: true;
  sourceType: 'latest' | 'file' | 'upload';
  sourceName: string;
  preRestoreBackupPath: string | null;
  rebuiltToLatestBuild: true;
  migrationsBefore: number;
  migrationsAfter: number;
  migrationsApplied: number;
  swapScheduled: boolean;
  counts: {
    users: number;
    orders: number;
    subscriptions: number;
    products: number;
    panels: number;
    transactions: number;
    userMessages: number;
  };
}

export class BackupRestoreError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: 400 | 404 | 409 | 413 = 400,
  ) {
    super(message);
    this.name = 'BackupRestoreError';
  }
}

export class BackupRestoreService {
  private readonly cfBackup: CloudflareBackupService;
  private restoreInFlight = false;

  constructor(
    private readonly sqlite: SqliteClient,
    private readonly db: AppDatabase,
    private readonly storage: DurableObjectStorage,
    bucket?: R2Bucket,
  ) {
    this.cfBackup = new CloudflareBackupService(sqlite, db, storage, bucket);
  }

  private countTable(table: string): number {
    try {
      const row = this.sqlite
        .prepare(`SELECT COUNT(*) AS cnt FROM "${table}"`)
        .get<{ cnt: number }>();
      return Number(row?.cnt ?? 0);
    } catch {
      return 0;
    }
  }

  private getCurrentCounts(): BackupRestoreResult['counts'] {
    return {
      users: this.countTable('users'),
      orders: this.countTable('orders'),
      subscriptions: this.countTable('subscriptions'),
      products: this.countTable('products'),
      panels: this.countTable('provider_instances'),
      transactions: this.countTable('wallet_transactions'),
      userMessages: this.countTable('user_messages'),
    };
  }

  private countMigrations(): number {
    try {
      const row = this.sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"')
        .get<{ cnt: number }>();
      return Number(row?.cnt ?? 0);
    } catch {
      return 0;
    }
  }

  listRestorableBackups(): RestorableBackupEntry[] {
    return this.cfBackup.listSnapshots().map((snap) => ({
      name: snap.id,
      fullPath: snap.filename,
      category: snap.note?.includes('pre-restore')
        ? 'pre-restore'
        : snap.note === 'manual'
          ? 'manual'
          : 'scheduled',
      sizeBytes: snap.sizeBytes,
      modifiedAtMs: snap.createdAt,
      restorable: snap.sizeBytes > 0,
    }));
  }

  findLatestAutoBackup(): RestorableBackupEntry | null {
    return this.listRestorableBackups()[0] ?? null;
  }

  async createBackupArchive(note = 'manual') {
    return this.cfBackup.createSnapshot(note, true);
  }

  async getLastBackupMeta() {
    return this.cfBackup.getLastBackupMeta();
  }

  private async runRestore(
    sourceType: 'latest' | 'file' | 'upload',
    sourceName: string,
    rawBytes: Uint8Array,
    adminUserId: number | null,
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<BackupRestoreResult> {
    if (this.restoreInFlight) {
      throw new BackupRestoreError(
        'RESTORE_IN_PROGRESS',
        'عملیات بازیابی دیگری هم‌اکنون در حال اجرا است.',
        409,
      );
    }
    this.restoreInFlight = true;
    try {
      const migrationsBefore = this.countMigrations();
      let preview;
      try {
        preview = await this.cfBackup.stageRestore(rawBytes, sourceName);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'فایل بکاپ نامعتبر است.';
        const code = msg.includes('subflow-compat') ? 'VPS_SQLITE_CONVERSION_REQUIRED' : 'INVALID_BACKUP';
        throw new BackupRestoreError(code, msg, 400);
      }
      const committed = await this.cfBackup.commitRestore(preview.token);
      const migrationsAfter = this.countMigrations();
      const counts = this.getCurrentCounts();

      try {
        this.db
          .insert(auditLogs)
          .values({
            adminUserId,
            action: 'system.backup_restore',
            targetType: 'system',
            targetId: sourceName,
            ipAddress: meta.ipAddress ?? null,
            userAgent: meta.userAgent ?? null,
            payloadJson: JSON.stringify({
              sourceType,
              sourceName,
              preRestoreBackupId: committed.preRestoreBackupId,
              restoredRows: committed.restoredRows,
            }),
            createdAt: Date.now(),
          })
          .run();
      } catch (auditErr) {
        logger.warn('backup.restore', 'Audit insert after restore failed', { error: String(auditErr) });
      }

      return {
        ok: true,
        sourceType,
        sourceName,
        preRestoreBackupPath: committed.preRestoreBackupId,
        rebuiltToLatestBuild: true,
        migrationsBefore,
        migrationsAfter,
        migrationsApplied: Math.max(0, migrationsAfter - migrationsBefore),
        swapScheduled: false,
        counts,
      };
    } finally {
      this.restoreInFlight = false;
    }
  }

  async restoreFromLatest(params: {
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    const latest = this.cfBackup.getLatestSnapshotBytes();
    if (!latest) {
      throw new BackupRestoreError(
        'NO_BACKUP_FOUND',
        'هیچ فایل بکاپ قابل بازگردانی در حافظه ورکر یافت نشد.',
        404,
      );
    }
    return this.runRestore('latest', latest.meta.id, latest.gzipBytes, params.adminUserId, params.meta);
  }

  async restoreFromNamedFile(params: {
    fileName: string;
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    const cleanedId = params.fileName
      .trim()
      .replace(/^subflow-backup-/, '')
      .replace(/\.subflow\.json\.gz$/, '');
    const snap = this.cfBackup.getLatestSnapshotBytes(cleanedId);
    if (!snap) {
      throw new BackupRestoreError(
        'BACKUP_NOT_FOUND',
        'اسنپ‌شات انتخاب‌شده یافت نشد.',
        404,
      );
    }
    return this.runRestore('file', snap.meta.id, snap.gzipBytes, params.adminUserId, params.meta);
  }

  async restoreFromUploadedBuffer(params: {
    bytes: Uint8Array;
    fileName: string;
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    const safeName = params.fileName?.trim().slice(0, 120) || 'manual-backup.subflow.json.gz';
    return this.runRestore('upload', safeName, params.bytes, params.adminUserId, params.meta);
  }
}
