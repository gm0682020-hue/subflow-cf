import { isNotNull } from 'drizzle-orm';
import { decryptAtRest } from '../core/security/crypto.js';
import type { AppDatabase, SqliteClient } from '../db/durable-sqlite-adapter.js';
import { receiptBlobs } from '../db/cloudflare-schema.js';
import { adminUsers, providerInstances, receipts } from '../db/schema.js';
import {
  CloudflareBackupService,
  type BackupMetaSummary,
} from '../platform/backup-restore.js';
import type { ReceiptStorage } from '../platform/receipt-storage.js';

export interface CompatStatusReport {
  architecture: 'cloudflare-do-sqlite';
  schemaVersion: string;
  coreSchemaVersion: string;
  migrationsCount: number;
  r2Enabled: boolean;
  receipts: {
    totalWithImage: number;
    storedInSqliteBlobs: number;
    missingCount: number;
    missingSampleKeys: string[];
  };
  adminAuth: {
    totalAdmins: number;
    scryptCompatibleCount: number;
    pbkdf2OnlyUsernames: string[];
    vpsReady: boolean;
  };
  panels: {
    totalPanels: number;
    undecryptableKeys: string[];
    loopbackOrPrivateUrls: Array<{ instanceKey: string; baseUrl: string }>;
  };
  portableReady: boolean;
  warnings: string[];
}

function isLoopbackOrPrivateHost(rawUrl: string): boolean {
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

export class CompatService {
  private readonly cfBackup: CloudflareBackupService;

  constructor(
    private readonly sqlite: SqliteClient,
    private readonly db: AppDatabase,
    private readonly storage: DurableObjectStorage,
    private readonly receiptStorage: ReceiptStorage,
    private readonly appEncryptionKey: string,
    bucket?: R2Bucket,
  ) {
    this.cfBackup = new CloudflareBackupService(sqlite, db, storage, bucket);
  }

  getCompatibilityStatus(): CompatStatusReport {
    let migrationsCount = 0;
    try {
      const row = this.sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"')
        .get<{ cnt: number }>();
      migrationsCount = Number(row?.cnt ?? 0);
    } catch {
      migrationsCount = 0;
    }

    const receiptRows = this.db
      .select({ imagePath: receipts.imagePath })
      .from(receipts)
      .where(isNotNull(receipts.imagePath))
      .all();

    const blobKeys = new Set(
      this.db
        .select({ fileKey: receiptBlobs.fileKey })
        .from(receiptBlobs)
        .all()
        .map((r) => r.fileKey),
    );

    const uniqueKeys = Array.from(
      new Set(
        receiptRows
          .map((r) => r.imagePath?.trim() ?? '')
          .filter((k) => k.length > 0),
      ),
    );
    const missingKeys = uniqueKeys.filter((k) => !blobKeys.has(k));

    const admins = this.db
      .select({
        username: adminUsers.username,
        passwordHash: adminUsers.passwordHash,
        totpSecretEnc: adminUsers.totpSecretEnc,
      })
      .from(adminUsers)
      .all();

    const pbkdf2OnlyUsernames: string[] = [];
    let scryptCompatibleCount = 0;
    for (const admin of admins) {
      if (admin.passwordHash.startsWith('pbkdf2$')) {
        pbkdf2OnlyUsernames.push(admin.username);
      } else {
        scryptCompatibleCount++;
      }
    }

    const panelRows = this.db
      .select({
        instanceKey: providerInstances.instanceKey,
        baseUrl: providerInstances.baseUrl,
        credentialsEnc: providerInstances.credentialsEnc,
      })
      .from(providerInstances)
      .all();

    const undecryptableKeys: string[] = [];
    const loopbackOrPrivateUrls: Array<{ instanceKey: string; baseUrl: string }> = [];

    for (const panel of panelRows) {
      try {
        decryptAtRest(panel.credentialsEnc, this.appEncryptionKey);
      } catch {
        undecryptableKeys.push(panel.instanceKey);
      }
      if (isLoopbackOrPrivateHost(panel.baseUrl)) {
        loopbackOrPrivateUrls.push({
          instanceKey: panel.instanceKey,
          baseUrl: panel.baseUrl,
        });
      }
    }

    const warnings: string[] = [];
    if (pbkdf2OnlyUsernames.length > 0) {
      warnings.push(
        `Admins [${pbkdf2OnlyUsernames.join(', ')}] use pbkdf2$ hashes; convert to dual-compatible scrypt or pass --admin-password when migrating to VPS.`,
      );
    }
    if (missingKeys.length > 0) {
      warnings.push(
        `${missingKeys.length} receipt image reference(s) are not in DO SQLite receipt_blobs (R2 fallback or original disk receipts may be required).`,
      );
    }
    if (undecryptableKeys.length > 0) {
      warnings.push(
        `Panels [${undecryptableKeys.join(', ')}] failed APP_ENCRYPTION_KEY decrypt check; supply --from-key/--to-key during conversion.`,
      );
    }
    if (loopbackOrPrivateUrls.length > 0) {
      warnings.push(
        `${loopbackOrPrivateUrls.length} panel endpoint(s) point to loopback/private hosts unreachable from Cloudflare Workers.`,
      );
    }

    return {
      architecture: 'cloudflare-do-sqlite',
      schemaVersion: '0015_instant_delivery_trust_clawback',
      coreSchemaVersion: '0015_instant_delivery_trust_clawback',
      migrationsCount,
      r2Enabled: this.receiptStorage.hasR2,
      receipts: {
        totalWithImage: uniqueKeys.length,
        storedInSqliteBlobs: blobKeys.size,
        missingCount: missingKeys.length,
        missingSampleKeys: missingKeys.slice(0, 10),
      },
      adminAuth: {
        totalAdmins: admins.length,
        scryptCompatibleCount,
        pbkdf2OnlyUsernames,
        vpsReady: pbkdf2OnlyUsernames.length === 0,
      },
      panels: {
        totalPanels: panelRows.length,
        undecryptableKeys,
        loopbackOrPrivateUrls,
      },
      portableReady:
        pbkdf2OnlyUsernames.length === 0 &&
        undecryptableKeys.length === 0 &&
        loopbackOrPrivateUrls.length === 0,
      warnings,
    };
  }

  async exportPortableArchive(): Promise<{
    meta: BackupMetaSummary;
    gzipBytes: Buffer;
  }> {
    const res = await this.cfBackup.buildPortableArchive(async (fileKey) => {
      const stored = await this.receiptStorage.readBytes(fileKey);
      return stored ? { bytes: stored.bytes, mime: stored.mime } : null;
    });
    return {
      meta: res.meta,
      gzipBytes: res.gzipBytes,
    };
  }
}
