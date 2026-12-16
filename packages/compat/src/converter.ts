import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  decryptAtRest,
  hashPasswordScrypt,
  reencryptPayload,
  sha256Hex,
} from './crypto.js';
import { applyMigrationsUpTo } from './migrations.js';
import {
  AUTOINCREMENT_TABLES,
  BACKUP_FORMAT,
  CF_ONLY_MIGRATION_TAGS,
  CF_SCHEMA_VERSION,
  CORE_SHARED_TABLES,
  detectImageExtension,
  extToMime,
  hasDangerousKeys,
  hydrateValueFromJson,
  isLoopbackOrPrivateUrl,
  normalizeReceiptFileKey,
  rewriteUrlWithMap,
  serializeValueForJson,
  SQLITE_SAFE_IDENT,
  VPS_SCHEMA_VERSION,
  type CloudflareBackupEnvelope,
} from './schema-map.js';
import { openCompatSqlite, type CompatSqliteDb, type PreferredEngine } from './sqlite-driver.js';

const SQLITE_MAGIC = 'SQLite format 3\0';
const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

export interface ArtifactInspectionReport {
  architecture: 'vps-sqlite' | 'cloudflare-snapshot';
  compressed: boolean;
  engineUsed: 'node:sqlite' | 'sql.js' | 'json';
  schemaVersion: string | null;
  migrationsCount: number;
  lastMigrationTag: string | null;
  integrityOk: boolean;
  foreignKeyViolations: number;
  totalRows: number;
  tableCounts: Record<string, number>;
  receipts: {
    totalWithImage: number;
    availableCount: number;
    missingKeys: string[];
  };
  adminAuth: {
    totalAdmins: number;
    scryptCount: number;
    pbkdf2Usernames: string[];
  };
  panels: {
    totalPanels: number;
    loopbackOrPrivateUrls: Array<{ instanceKey: string; baseUrl: string }>;
    decryptionOk: boolean | null;
    undecryptablePanelKeys: string[];
  };
  warnings: string[];
}

export interface ConversionReport {
  direction: 'vps-to-cf' | 'cf-to-vps';
  sourceArchitecture: 'vps-sqlite' | 'cloudflare-snapshot';
  targetArchitecture: 'cloudflare-do-sqlite' | 'vps-sqlite';
  schemaVersion: string;
  migrationsAppliedToSource: string[];
  tableCounts: Record<string, number>;
  totalRows: number;
  receiptsEmbeddedOrExtracted: number;
  missingReceiptKeys: string[];
  reencryptedCount: number;
  rewrittenPanelUrls: Array<{ instanceKey: string; from: string; to: string }>;
  pbkdf2AdminUsernames: string[];
  convertedAdminPasswords: string[];
  loopbackOrPrivatePanelUrls: Array<{ instanceKey: string; baseUrl: string }>;
  foreignKeyViolations: number;
  integrityOk: boolean;
  sha256: string;
  outputSizeBytes: number;
  warnings: string[];
}

export interface VpsToCfOptions {
  inputPath?: string;
  inputBytes?: Uint8Array;
  outputPath?: string;
  receiptsDir?: string;
  fetchedReceipts?: Map<string, { bytes: Uint8Array; mime?: string }>;
  fromEncryptionKey?: string;
  toEncryptionKey?: string;
  panelUrlMap?: Record<string, string>;
  clearSessions?: boolean;
  migrationsDir?: string;
  engine?: PreferredEngine;
}

export interface CfToVpsOptions {
  inputPath?: string;
  inputBytes?: Uint8Array;
  outputPath?: string;
  outReceiptsDir?: string;
  fromEncryptionKey?: string;
  toEncryptionKey?: string;
  panelUrlMap?: Record<string, string>;
  resetAdminPasswords?: Record<string, string>;
  clearSessions?: boolean;
  compressGzip?: boolean;
  migrationsDir?: string;
  engine?: PreferredEngine;
}

export interface ExtractedReceiptFile {
  fileKey: string;
  mime: string;
  sha256: string;
  bytes: Uint8Array;
}

function isGzipBytes(buf: Uint8Array): boolean {
  return buf.byteLength >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function isSqliteMagicBytes(buf: Uint8Array): boolean {
  if (buf.byteLength < 16) return false;
  return Buffer.from(buf.subarray(0, 16)).toString('ascii') === SQLITE_MAGIC;
}

function maybeGunzip(rawBytes: Uint8Array): { bytes: Uint8Array; compressed: boolean } {
  if (!isGzipBytes(rawBytes)) {
    return { bytes: rawBytes, compressed: false };
  }
  const decoded = zlib.gunzipSync(rawBytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  return { bytes: new Uint8Array(decoded), compressed: true };
}

function parseEnvelopeJson(rawBytes: Uint8Array): CloudflareBackupEnvelope {
  const text = Buffer.from(rawBytes).toString('utf8');
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid backup envelope root JSON.');
  }
  const rec = parsed as Record<string, unknown>;
  if (hasDangerousKeys(rec) || rec.format !== BACKUP_FORMAT) {
    throw new Error(`Unsupported backup envelope format (expected ${BACKUP_FORMAT}).`);
  }
  if (!rec.tables || typeof rec.tables !== 'object' || Array.isArray(rec.tables)) {
    throw new Error('Missing tables map inside Cloudflare backup envelope.');
  }
  return rec as unknown as CloudflareBackupEnvelope;
}

function readReceiptFromDiskSafe(receiptsDir: string, rawPath: string): Uint8Array | null {
  const baseRoot = path.resolve(receiptsDir);
  if (!fs.existsSync(baseRoot)) return null;

  const normalizedKey = normalizeReceiptFileKey(rawPath);
  const relClean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const candidates = [
    ...(relClean && !relClean.includes('..') ? [path.resolve(baseRoot, relClean)] : []),
    ...(normalizedKey ? [path.resolve(baseRoot, normalizedKey)] : []),
  ];

  for (const full of candidates) {
    const rel = path.relative(baseRoot, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (!fs.existsSync(full)) continue;
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    return new Uint8Array(fs.readFileSync(full));
  }
  return null;
}

function resolveInputBytes(opts: { inputPath?: string; inputBytes?: Uint8Array }): Uint8Array {
  if (opts.inputBytes) return opts.inputBytes;
  if (opts.inputPath) return new Uint8Array(fs.readFileSync(opts.inputPath));
  throw new Error('Either inputPath or inputBytes must be supplied.');
}

async function openSqliteFromVpsInput(opts: {
  inputPath?: string;
  inputBytes?: Uint8Array;
  engine?: PreferredEngine;
}): Promise<{ db: CompatSqliteDb; compressed: boolean }> {
  if (opts.inputPath) {
    const header = Buffer.alloc(16);
    const fd = fs.openSync(opts.inputPath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, header, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    const prefix = new Uint8Array(header.subarray(0, bytesRead));
    if (isGzipBytes(prefix)) {
      const { bytes } = maybeGunzip(new Uint8Array(fs.readFileSync(opts.inputPath)));
      if (!isSqliteMagicBytes(bytes)) {
        throw new Error('Compressed VPS backup is not a valid SQLite binary database.');
      }
      const db = await openCompatSqlite({ bytes, engine: opts.engine });
      return { db, compressed: true };
    }
    if (!isSqliteMagicBytes(prefix)) {
      throw new Error('Input file is not a valid SQLite binary (.db / .sqlite / .db.gz).');
    }
    const db = await openCompatSqlite({ filePath: opts.inputPath, engine: opts.engine });
    return { db, compressed: false };
  }

  const raw = resolveInputBytes(opts);
  const { bytes, compressed } = maybeGunzip(raw);
  if (!isSqliteMagicBytes(bytes)) {
    throw new Error('Input bytes do not start with SQLite format 3 header.');
  }
  const db = await openCompatSqlite({ bytes, engine: opts.engine });
  return { db, compressed };
}

function auditKeyAndPanels(
  panelRows: Record<string, unknown>[],
  encKey?: string,
): {
  loopbackOrPrivateUrls: Array<{ instanceKey: string; baseUrl: string }>;
  undecryptablePanelKeys: string[];
  decryptionOk: boolean | null;
} {
  const loopbackOrPrivateUrls: Array<{ instanceKey: string; baseUrl: string }> = [];
  const undecryptablePanelKeys: string[] = [];

  for (const row of panelRows) {
    const instanceKey = String(row.instance_key ?? '');
    const baseUrl = String(row.base_url ?? '');
    if (baseUrl && isLoopbackOrPrivateUrl(baseUrl)) {
      loopbackOrPrivateUrls.push({ instanceKey, baseUrl });
    }
    if (encKey) {
      const enc = typeof row.credentials_enc === 'string' ? row.credentials_enc : '';
      if (enc) {
        try {
          decryptAtRest(enc, encKey);
        } catch {
          undecryptablePanelKeys.push(instanceKey);
        }
      }
    }
  }

  return {
    loopbackOrPrivateUrls,
    undecryptablePanelKeys,
    decryptionOk: encKey ? undecryptablePanelKeys.length === 0 : null,
  };
}

export async function inspectArtifact(opts: {
  inputPath?: string;
  inputBytes?: Uint8Array;
  receiptsDir?: string;
  appEncryptionKey?: string;
  engine?: PreferredEngine;
}): Promise<ArtifactInspectionReport> {
  const raw = resolveInputBytes(opts);
  const { bytes, compressed } = maybeGunzip(raw);

  if (isSqliteMagicBytes(bytes)) {
    const db = await openCompatSqlite(
      opts.inputPath && !compressed
        ? { filePath: opts.inputPath, engine: opts.engine }
        : { bytes, engine: opts.engine },
    );
    try {
      const integrityRow = db.get<Record<string, unknown>>('PRAGMA integrity_check');
      const integrityVal = integrityRow ? Object.values(integrityRow)[0] : '';
      const integrityOk = String(integrityVal).toLowerCase() === 'ok';
      const fkViolations = db.all('PRAGMA foreign_key_check').length;

      const existingTables = new Set(
        db
          .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
          .map((r) => r.name),
      );

      let migrationsCount = 0;
      let lastMigrationTag: string | null = null;
      if (existingTables.has('__drizzle_migrations')) {
        const migRows = db.all<{ hash: string; created_at: number }>(
          'SELECT hash, created_at FROM "__drizzle_migrations" ORDER BY created_at ASC',
        );
        migrationsCount = migRows.length;
        lastMigrationTag = migRows[migRows.length - 1]?.hash ?? null;
      }

      const tableCounts: Record<string, number> = {};
      let totalRows = 0;
      for (const tbl of existingTables) {
        if (tbl.startsWith('sqlite_') || tbl.startsWith('_cf_') || !SQLITE_SAFE_IDENT.test(tbl)) {
          continue;
        }
        if (tbl === 'backup_snapshots' || tbl === '__drizzle_migrations') continue;
        const cRow = db.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM "${tbl}"`);
        const cnt = Number(cRow?.cnt ?? 0);
        tableCounts[tbl] = cnt;
        totalRows += cnt;
      }

      const receiptRows = existingTables.has('receipts')
        ? db.all<{ image_path: string | null }>('SELECT image_path FROM receipts WHERE image_path IS NOT NULL')
        : [];
      const uniqueImages = Array.from(
        new Set(
          receiptRows
            .map((r) => r.image_path?.trim() ?? '')
            .filter(Boolean),
        ),
      );
      const blobKeys = existingTables.has('receipt_blobs')
        ? new Set(db.all<{ file_key: string }>('SELECT file_key FROM receipt_blobs').map((r) => r.file_key))
        : new Set<string>();
      const missingKeys: string[] = [];
      let availableCount = 0;
      for (const img of uniqueImages) {
        const key = normalizeReceiptFileKey(img);
        const foundInBlobs = key ? blobKeys.has(key) : false;
        const foundOnDisk = opts.receiptsDir ? Boolean(readReceiptFromDiskSafe(opts.receiptsDir, img)) : false;
        if (foundInBlobs || foundOnDisk) {
          availableCount++;
        } else {
          missingKeys.push(img);
        }
      }

      const admins = existingTables.has('admin_users')
        ? db.all<{ username: string; password_hash: string }>('SELECT username, password_hash FROM admin_users')
        : [];
      const pbkdf2Usernames = admins
        .filter((a) => a.password_hash.startsWith('pbkdf2$'))
        .map((a) => a.username);
      const scryptCount = admins.length - pbkdf2Usernames.length;

      const panels = existingTables.has('provider_instances')
        ? db.all<Record<string, unknown>>('SELECT instance_key, base_url, credentials_enc FROM provider_instances')
        : [];
      const panelAudit = auditKeyAndPanels(panels, opts.appEncryptionKey);

      const warnings: string[] = [];
      if (!integrityOk) warnings.push('SQLite PRAGMA integrity_check did not return ok.');
      if (fkViolations > 0) warnings.push(`Detected ${fkViolations} foreign key constraint violation(s).`);
      if (missingKeys.length > 0 && opts.receiptsDir) {
        warnings.push(`${missingKeys.length} receipt image(s) missing from ${opts.receiptsDir}.`);
      } else if (uniqueImages.length > 0 && !opts.receiptsDir && !existingTables.has('receipt_blobs')) {
        warnings.push(`${uniqueImages.length} receipt image(s) exist; supply --receipts-dir during VPS -> CF conversion.`);
      }
      if (panelAudit.loopbackOrPrivateUrls.length > 0) {
        warnings.push(
          `${panelAudit.loopbackOrPrivateUrls.length} panel(s) point to loopback/private URLs; pass --panel-url-map when migrating to Cloudflare.`,
        );
      }
      if (panelAudit.undecryptablePanelKeys.length > 0) {
        warnings.push(`Panels [${panelAudit.undecryptablePanelKeys.join(', ')}] do not match supplied APP_ENCRYPTION_KEY.`);
      }

      return {
        architecture: 'vps-sqlite',
        compressed,
        engineUsed: db.engine,
        schemaVersion: existingTables.has('receipt_blobs') ? CF_SCHEMA_VERSION : VPS_SCHEMA_VERSION,
        migrationsCount,
        lastMigrationTag,
        integrityOk,
        foreignKeyViolations: fkViolations,
        totalRows,
        tableCounts,
        receipts: {
          totalWithImage: uniqueImages.length,
          availableCount,
          missingKeys,
        },
        adminAuth: {
          totalAdmins: admins.length,
          scryptCount,
          pbkdf2Usernames,
        },
        panels: {
          totalPanels: panels.length,
          loopbackOrPrivateUrls: panelAudit.loopbackOrPrivateUrls,
          decryptionOk: panelAudit.decryptionOk,
          undecryptablePanelKeys: panelAudit.undecryptablePanelKeys,
        },
        warnings,
      };
    } finally {
      db.close();
    }
  }

  // Cloudflare portable snapshot (.subflow.json.gz / .json)
  const envelope = parseEnvelopeJson(bytes);
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
  for (const [tbl, rows] of Object.entries(envelope.tables)) {
    if (!Array.isArray(rows)) continue;
    tableCounts[tbl] = rows.length;
    totalRows += rows.length;
  }

  const receiptRows = envelope.tables.receipts ?? [];
  const blobKeys = new Set(
    (envelope.tables.receipt_blobs ?? [])
      .map((r) => (typeof r.file_key === 'string' ? r.file_key : ''))
      .filter(Boolean),
  );
  const uniqueImages = Array.from(
    new Set(
      receiptRows
        .map((r) => (typeof r.image_path === 'string' ? r.image_path.trim() : ''))
        .filter(Boolean),
    ),
  );
  const missingKeys = uniqueImages.filter((img) => {
    const key = normalizeReceiptFileKey(img);
    return !key || !blobKeys.has(key);
  });

  const admins = envelope.tables.admin_users ?? [];
  const pbkdf2Usernames = admins
    .filter((a) => typeof a.password_hash === 'string' && a.password_hash.startsWith('pbkdf2$'))
    .map((a) => String(a.username ?? ''));
  const scryptCount = admins.length - pbkdf2Usernames.length;

  const panels = envelope.tables.provider_instances ?? [];
  const panelAudit = auditKeyAndPanels(panels, opts.appEncryptionKey);

  const warnings: string[] = [];
  if (pbkdf2Usernames.length > 0) {
    warnings.push(
      `Admins [${pbkdf2Usernames.join(', ')}] use pbkdf2$ hashes; pass --admin-password <user>=<pass> when converting CF -> VPS.`,
    );
  }
  if (missingKeys.length > 0) {
    warnings.push(`${missingKeys.length} receipt image(s) missing inside receipt_blobs.`);
  }
  if (panelAudit.undecryptablePanelKeys.length > 0) {
    warnings.push(`Panels [${panelAudit.undecryptablePanelKeys.join(', ')}] do not match supplied APP_ENCRYPTION_KEY.`);
  }

  return {
    architecture: 'cloudflare-snapshot',
    compressed,
    engineUsed: 'json',
    schemaVersion: envelope.schemaVersion || CF_SCHEMA_VERSION,
    migrationsCount: 15,
    lastMigrationTag: CF_SCHEMA_VERSION,
    integrityOk: true,
    foreignKeyViolations: 0,
    totalRows,
    tableCounts,
    receipts: {
      totalWithImage: uniqueImages.length,
      availableCount: uniqueImages.length - missingKeys.length,
      missingKeys,
    },
    adminAuth: {
      totalAdmins: admins.length,
      scryptCount,
      pbkdf2Usernames,
    },
    panels: {
      totalPanels: panels.length,
      loopbackOrPrivateUrls: panelAudit.loopbackOrPrivateUrls,
      decryptionOk: panelAudit.decryptionOk,
      undecryptablePanelKeys: panelAudit.undecryptablePanelKeys,
    },
    warnings,
  };
}

export async function convertVpsToCloudflare(opts: VpsToCfOptions): Promise<{
  gzipBytes: Buffer;
  filename: string;
  envelope: CloudflareBackupEnvelope;
  report: ConversionReport;
}> {
  const { db } = await openSqliteFromVpsInput(opts);
  try {
    const integrityRow = db.get<Record<string, unknown>>('PRAGMA integrity_check');
    const integrityVal = integrityRow ? Object.values(integrityRow)[0] : '';
    const integrityOk = String(integrityVal).toLowerCase() === 'ok';
    if (!integrityOk) {
      throw new Error(`Source VPS SQLite failed PRAGMA integrity_check: ${String(integrityVal)}`);
    }

    const baseTables = new Set(
      db
        .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map((r) => r.name),
    );
    if (!baseTables.has('users') || !baseTables.has('settings')) {
      throw new Error('Source SQLite database does not appear to be a valid SubFlow database.');
    }

    const { applied: migrationsApplied } = applyMigrationsUpTo(db, {
      maxPrefix: VPS_SCHEMA_VERSION,
      migrationsDir: opts.migrationsDir,
      recordDrizzleShaHash: true,
      excludeTags: CF_ONLY_MIGRATION_TAGS,
    });

    const fkViolations = db.all('PRAGMA foreign_key_check').length;
    const existingTables = new Set(
      db
        .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map((r) => r.name),
    );

    const tables: Record<string, Record<string, unknown>[]> = {};
    const tableCounts: Record<string, number> = {};
    let totalRows = 0;
    let reencryptedCount = 0;
    const rewrittenPanelUrls: Array<{ instanceKey: string; from: string; to: string }> = [];
    const loopbackOrPrivatePanelUrls: Array<{ instanceKey: string; baseUrl: string }> = [];
    const warnings: string[] = [];

    const doReencrypt = Boolean(
      opts.fromEncryptionKey &&
        opts.toEncryptionKey &&
        opts.fromEncryptionKey !== opts.toEncryptionKey,
    );

    for (const tableName of CORE_SHARED_TABLES) {
      if (!existingTables.has(tableName) || !SQLITE_SAFE_IDENT.test(tableName)) continue;
      if (tableName === 'admin_sessions' && opts.clearSessions) {
        tables[tableName] = [];
        tableCounts[tableName] = 0;
        continue;
      }

      const rawRows = db.all<Record<string, unknown>>(`SELECT * FROM "${tableName}"`);
      const outRows: Record<string, unknown>[] = [];

      for (const rawRow of rawRows) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawRow)) {
          out[k] = serializeValueForJson(v);
        }

        if (tableName === 'provider_instances') {
          const instanceKey = String(out.instance_key ?? '');
          const origUrl = String(out.base_url ?? '');
          const rewrittenUrl = rewriteUrlWithMap(origUrl, opts.panelUrlMap);
          if (rewrittenUrl !== origUrl) {
            rewrittenPanelUrls.push({ instanceKey, from: origUrl, to: rewrittenUrl });
            out.base_url = rewrittenUrl;
          }
          if (isLoopbackOrPrivateUrl(String(out.base_url ?? ''))) {
            loopbackOrPrivatePanelUrls.push({ instanceKey, baseUrl: String(out.base_url ?? '') });
          }
          if (doReencrypt && typeof out.credentials_enc === 'string' && out.credentials_enc.length > 0) {
            out.credentials_enc = reencryptPayload(
              out.credentials_enc,
              opts.fromEncryptionKey!,
              opts.toEncryptionKey!,
            );
            reencryptedCount++;
          }
        }

        if (tableName === 'admin_users' && doReencrypt && typeof out.totp_secret_enc === 'string' && out.totp_secret_enc.length > 0) {
          out.totp_secret_enc = reencryptPayload(
            out.totp_secret_enc,
            opts.fromEncryptionKey!,
            opts.toEncryptionKey!,
          );
          reencryptedCount++;
        }

        if (tableName === 'receipts' && typeof out.image_path === 'string' && out.image_path.trim()) {
          const normalized = normalizeReceiptFileKey(out.image_path);
          if (normalized) {
            out.image_path = normalized;
          }
        }

        outRows.push(out);
      }

      tables[tableName] = outRows;
      tableCounts[tableName] = outRows.length;
      totalRows += outRows.length;
    }

    // Hydrate receipt_blobs from fetched map, local --receipts-dir, or existing receipt_blobs table
    const existingBlobsByKey = new Map<string, Record<string, unknown>>();
    if (existingTables.has('receipt_blobs')) {
      for (const blobRow of db.all<Record<string, unknown>>('SELECT * FROM receipt_blobs')) {
        const k = typeof blobRow.file_key === 'string' ? normalizeReceiptFileKey(blobRow.file_key) : null;
        if (!k) continue;
        existingBlobsByKey.set(k, {
          ...blobRow,
          file_key: k,
          data: serializeValueForJson(blobRow.data),
        });
      }
    }

    const rawReceipts = db.all<{ image_path: string | null; created_at: number | null }>(
      'SELECT image_path, created_at FROM receipts WHERE image_path IS NOT NULL',
    );
    const missingReceiptKeys: string[] = [];
    const seenReceiptKeys = new Set<string>();

    for (const r of rawReceipts) {
      const rawImg = r.image_path?.trim() ?? '';
      if (!rawImg) continue;
      const fileKey = normalizeReceiptFileKey(rawImg);
      if (!fileKey || seenReceiptKeys.has(fileKey)) continue;
      seenReceiptKeys.add(fileKey);

      if (existingBlobsByKey.has(fileKey)) continue;

      let imgBytes: Uint8Array | null = null;
      const fetched = opts.fetchedReceipts?.get(fileKey) ?? opts.fetchedReceipts?.get(rawImg);
      if (fetched && fetched.bytes.byteLength > 0) {
        imgBytes = fetched.bytes;
      } else if (opts.receiptsDir) {
        imgBytes = readReceiptFromDiskSafe(opts.receiptsDir, rawImg);
      }

      if (!imgBytes || imgBytes.byteLength === 0) {
        missingReceiptKeys.push(rawImg);
        continue;
      }

      const ext = detectImageExtension(imgBytes);
      if (!ext) {
        warnings.push(`Skipped non-image receipt file "${rawImg}" (invalid JPEG/PNG/WEBP magic bytes).`);
        missingReceiptKeys.push(rawImg);
        continue;
      }

      existingBlobsByKey.set(fileKey, {
        file_key: fileKey,
        mime: extToMime(ext),
        size_bytes: imgBytes.byteLength,
        sha256: sha256Hex(imgBytes),
        data: serializeValueForJson(imgBytes),
        created_at: Number(r.created_at ?? Date.now()),
      });
    }

    const receiptBlobRows = Array.from(existingBlobsByKey.values());
    tables.receipt_blobs = receiptBlobRows;
    tableCounts.receipt_blobs = receiptBlobRows.length;
    totalRows += receiptBlobRows.length;

    const sequences: Record<string, number> = {};
    if (existingTables.has('sqlite_sequence')) {
      for (const s of db.all<{ name: string; seq: number }>('SELECT name, seq FROM sqlite_sequence')) {
        if (SQLITE_SAFE_IDENT.test(s.name)) {
          sequences[s.name] = Number(s.seq ?? 0);
        }
      }
    }

    const pbkdf2AdminUsernames = (tables.admin_users ?? [])
      .filter((a) => typeof a.password_hash === 'string' && a.password_hash.startsWith('pbkdf2$'))
      .map((a) => String(a.username ?? ''));

    if (loopbackOrPrivatePanelUrls.length > 0) {
      warnings.push(
        `${loopbackOrPrivatePanelUrls.length} panel endpoint(s) still point to loopback/private hosts unreachable from Cloudflare Workers; rewrite via --panel-url-map or Admin Panels tab.`,
      );
    }
    if (missingReceiptKeys.length > 0) {
      warnings.push(
        `${missingReceiptKeys.length} receipt image(s) could not be found on disk/HTTP and were omitted from receipt_blobs.`,
      );
    }

    const now = Date.now();
    const envelope: CloudflareBackupEnvelope = {
      format: BACKUP_FORMAT,
      schemaVersion: CF_SCHEMA_VERSION,
      architecture: 'vps-sqlite',
      createdAt: now,
      sequences,
      tables,
      compat: {
        sourceApp: 'subflow-public',
        sourceFormat: 'vps-sqlite',
        receiptBlobCount: receiptBlobRows.length,
        missingReceiptKeys,
        pbkdf2AdminUsernames,
        reencrypted: doReencrypt,
      },
    };

    const jsonStr = JSON.stringify(envelope);
    const gzipBytes = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 6 });
    const sha256 = sha256Hex(gzipBytes);
    const filename = `subflow-cf-migrated-${new Date(now).toISOString().replace(/[:.]/g, '-')}.subflow.json.gz`;

    if (opts.outputPath) {
      fs.mkdirSync(path.dirname(path.resolve(opts.outputPath)), { recursive: true });
      fs.writeFileSync(opts.outputPath, gzipBytes, { mode: 0o600 });
    }

    return {
      gzipBytes,
      filename,
      envelope,
      report: {
        direction: 'vps-to-cf',
        sourceArchitecture: 'vps-sqlite',
        targetArchitecture: 'cloudflare-do-sqlite',
        schemaVersion: CF_SCHEMA_VERSION,
        migrationsAppliedToSource: migrationsApplied,
        tableCounts,
        totalRows,
        receiptsEmbeddedOrExtracted: receiptBlobRows.length,
        missingReceiptKeys,
        reencryptedCount,
        rewrittenPanelUrls,
        pbkdf2AdminUsernames,
        convertedAdminPasswords: [],
        loopbackOrPrivatePanelUrls,
        foreignKeyViolations: fkViolations,
        integrityOk: true,
        sha256,
        outputSizeBytes: gzipBytes.byteLength,
        warnings,
      },
    };
  } finally {
    db.close();
  }
}

export async function convertCloudflareToVps(opts: CfToVpsOptions): Promise<{
  outputBytes: Uint8Array;
  extractedReceipts: ExtractedReceiptFile[];
  report: ConversionReport;
}> {
  const raw = resolveInputBytes(opts);
  const { bytes } = maybeGunzip(raw);
  if (isSqliteMagicBytes(bytes)) {
    throw new Error('Input is already a binary SQLite file; expected a .subflow.json.gz snapshot.');
  }
  const envelope = parseEnvelopeJson(bytes);

  const db = await openCompatSqlite({ engine: opts.engine });
  try {
    // Build clean upstream VPS schema (0000..0013 + 0015, without 0014 Cloudflare-only tables)
    applyMigrationsUpTo(db, {
      maxPrefix: VPS_SCHEMA_VERSION,
      migrationsDir: opts.migrationsDir,
      recordDrizzleShaHash: true,
      excludeTags: CF_ONLY_MIGRATION_TAGS,
    });

    const tableCounts: Record<string, number> = {};
    let totalRows = 0;
    let reencryptedCount = 0;
    const rewrittenPanelUrls: Array<{ instanceKey: string; from: string; to: string }> = [];
    const convertedAdminPasswords: string[] = [];
    const pbkdf2AdminUsernames: string[] = [];
    const loopbackOrPrivatePanelUrls: Array<{ instanceKey: string; baseUrl: string }> = [];
    const warnings: string[] = [];

    const doReencrypt = Boolean(
      opts.fromEncryptionKey &&
        opts.toEncryptionKey &&
        opts.fromEncryptionKey !== opts.toEncryptionKey,
    );

    const passwordMap = opts.resetAdminPasswords ?? {};

    db.transaction(() => {
      db.exec('DROP TRIGGER IF EXISTS trg_audit_logs_no_update');
      db.exec('DROP TRIGGER IF EXISTS trg_audit_logs_no_delete');

      try {
        for (const tableName of [...CORE_SHARED_TABLES].reverse()) {
          if (!SQLITE_SAFE_IDENT.test(tableName)) continue;
          const exists = db.get<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
            [tableName],
          );
          if (!exists) continue;
          db.exec(`DELETE FROM "${tableName}"`);
        }

        const maxIds: Record<string, number> = {};

        for (const tableName of CORE_SHARED_TABLES) {
          if (!SQLITE_SAFE_IDENT.test(tableName)) continue;
          if (tableName === 'admin_sessions' && opts.clearSessions) {
            tableCounts[tableName] = 0;
            continue;
          }

          const rows = envelope.tables[tableName];
          if (!Array.isArray(rows) || rows.length === 0) {
            tableCounts[tableName] = 0;
            continue;
          }

          const colRows = db.all<{ name: string }>(`PRAGMA table_info("${tableName}")`);
          const validCols = new Set(colRows.map((c) => c.name));
          let insertedForTable = 0;

          for (const origRow of rows) {
            if (!origRow || typeof origRow !== 'object' || Array.isArray(origRow) || hasDangerousKeys(origRow)) {
              throw new Error(`Invalid row object in snapshot table ${tableName}`);
            }

            const row: Record<string, unknown> = { ...origRow };

            if (tableName === 'provider_instances') {
              const instanceKey = String(row.instance_key ?? '');
              const origUrl = String(row.base_url ?? '');
              const nextUrl = rewriteUrlWithMap(origUrl, opts.panelUrlMap);
              if (nextUrl !== origUrl) {
                rewrittenPanelUrls.push({ instanceKey, from: origUrl, to: nextUrl });
                row.base_url = nextUrl;
              }
              if (isLoopbackOrPrivateUrl(String(row.base_url ?? ''))) {
                loopbackOrPrivatePanelUrls.push({ instanceKey, baseUrl: String(row.base_url ?? '') });
              }
              if (doReencrypt && typeof row.credentials_enc === 'string' && row.credentials_enc.length > 0) {
                row.credentials_enc = reencryptPayload(
                  row.credentials_enc,
                  opts.fromEncryptionKey!,
                  opts.toEncryptionKey!,
                );
                reencryptedCount++;
              }
            }

            if (tableName === 'admin_users') {
              const username = String(row.username ?? '');
              if (typeof passwordMap[username] === 'string' && passwordMap[username]!.length > 0) {
                row.password_hash = hashPasswordScrypt(passwordMap[username]!);
                convertedAdminPasswords.push(username);
              } else if (typeof row.password_hash === 'string' && row.password_hash.startsWith('pbkdf2$')) {
                pbkdf2AdminUsernames.push(username);
              }
              if (doReencrypt && typeof row.totp_secret_enc === 'string' && row.totp_secret_enc.length > 0) {
                row.totp_secret_enc = reencryptPayload(
                  row.totp_secret_enc,
                  opts.fromEncryptionKey!,
                  opts.toEncryptionKey!,
                );
                reencryptedCount++;
              }
            }

            if (tableName === 'receipts' && typeof row.image_path === 'string' && row.image_path.trim()) {
              const normalized = normalizeReceiptFileKey(row.image_path);
              if (normalized) {
                row.image_path = normalized;
              }
            }

            const cols = Object.keys(row).filter(
              (c) => SQLITE_SAFE_IDENT.test(c) && validCols.has(c),
            );
            if (cols.length === 0) continue;

            if (typeof row.id === 'number' && Number.isFinite(row.id)) {
              maxIds[tableName] = Math.max(maxIds[tableName] ?? 0, row.id);
            }

            const placeholders = cols.map(() => '?').join(', ');
            const colSql = cols.map((c) => `"${c}"`).join(', ');
            const vals = cols.map((c) => hydrateValueFromJson(row[c]));
            db.run(`INSERT INTO "${tableName}" (${colSql}) VALUES (${placeholders})`, vals);
            insertedForTable++;
            totalRows++;
          }

          tableCounts[tableName] = insertedForTable;
        }

        // Preserve autoincrement counters across CF -> VPS
        const seqTableExists = db.get<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'",
        );
        if (seqTableExists) {
          for (const tbl of AUTOINCREMENT_TABLES) {
            const seqVal = Math.max(
              maxIds[tbl] ?? 0,
              Number(envelope.sequences?.[tbl] ?? 0),
            );
            if (seqVal <= 0) continue;
            const existing = db.get<{ seq: number }>(
              'SELECT seq FROM sqlite_sequence WHERE name = ?',
              [tbl],
            );
            if (existing) {
              db.run('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', [seqVal, tbl]);
            } else {
              db.run('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', [tbl, seqVal]);
            }
          }
        }
      } finally {
        db.exec(`
          CREATE TRIGGER IF NOT EXISTS "trg_audit_logs_no_update" BEFORE UPDATE ON "audit_logs"
          BEGIN
            SELECT RAISE(ABORT, 'audit_logs is immutable');
          END
        `);
        db.exec(`
          CREATE TRIGGER IF NOT EXISTS "trg_audit_logs_no_delete" BEFORE DELETE ON "audit_logs"
          BEGIN
            SELECT RAISE(ABORT, 'audit_logs is immutable');
          END
        `);
      }
    });

    const fkRows = db.all('PRAGMA foreign_key_check');
    if (fkRows.length > 0) {
      throw new Error(`Converted VPS SQLite failed PRAGMA foreign_key_check (${fkRows.length} violation(s)).`);
    }

    const integrityRow = db.get<Record<string, unknown>>('PRAGMA integrity_check');
    const integrityVal = integrityRow ? Object.values(integrityRow)[0] : '';
    const integrityOk = String(integrityVal).toLowerCase() === 'ok';
    if (!integrityOk) {
      throw new Error(`Converted VPS SQLite failed PRAGMA integrity_check: ${String(integrityVal)}`);
    }

    // Extract receipt_blobs cleanly to files / buffers
    const extractedReceipts: ExtractedReceiptFile[] = [];
    const extractedKeys = new Set<string>();
    for (const blobRow of envelope.tables.receipt_blobs ?? []) {
      const fileKey = normalizeReceiptFileKey(
        typeof blobRow.file_key === 'string' ? blobRow.file_key : '',
      );
      if (!fileKey || extractedKeys.has(fileKey)) continue;
      const hydrated = hydrateValueFromJson(blobRow.data);
      if (!(hydrated instanceof Uint8Array) || hydrated.byteLength === 0) continue;
      const ext = detectImageExtension(hydrated);
      if (!ext) {
        warnings.push(`Skipped corrupt receipt_blob "${fileKey}" without valid JPEG/PNG/WEBP magic bytes.`);
        continue;
      }

      const bytesCopy = new Uint8Array(hydrated);
      extractedReceipts.push({
        fileKey,
        mime: extToMime(ext),
        sha256: sha256Hex(bytesCopy),
        bytes: bytesCopy,
      });
      extractedKeys.add(fileKey);

      if (opts.outReceiptsDir) {
        const baseOut = path.resolve(opts.outReceiptsDir);
        fs.mkdirSync(baseOut, { recursive: true });
        const dst = path.resolve(baseOut, fileKey);
        const rel = path.relative(baseOut, dst);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
          throw new Error(`Unsafe receipt extraction path rejected: ${fileKey}`);
        }
        fs.writeFileSync(dst, bytesCopy, { mode: 0o600 });
      }
    }

    const receiptRows = envelope.tables.receipts ?? [];
    const missingReceiptKeys = receiptRows
      .map((r) => (typeof r.image_path === 'string' ? r.image_path.trim() : ''))
      .filter((rawKey) => {
        if (!rawKey) return false;
        const norm = normalizeReceiptFileKey(rawKey);
        return !norm || !extractedKeys.has(norm);
      });

    if (pbkdf2AdminUsernames.length > 0) {
      warnings.push(
        `Admins [${pbkdf2AdminUsernames.join(', ')}] use pbkdf2$ hashes which upstream subflow-public cannot verify; pass --admin-password user=newpass or convert inside CF Web Admin before exporting.`,
      );
    }
    if (missingReceiptKeys.length > 0) {
      warnings.push(`${missingReceiptKeys.length} receipt row(s) had no binary blob in snapshot.`);
    }

    const rawDbBytes = db.exportBytes();
    const shouldGzip = Boolean(opts.compressGzip || (opts.outputPath && opts.outputPath.endsWith('.gz')));
    const outputBytes = shouldGzip
      ? new Uint8Array(zlib.gzipSync(Buffer.from(rawDbBytes), { level: 6 }))
      : rawDbBytes;

    if (opts.outputPath) {
      fs.mkdirSync(path.dirname(path.resolve(opts.outputPath)), { recursive: true });
      fs.writeFileSync(opts.outputPath, outputBytes, { mode: 0o600 });
    }

    return {
      outputBytes,
      extractedReceipts,
      report: {
        direction: 'cf-to-vps',
        sourceArchitecture: 'cloudflare-snapshot',
        targetArchitecture: 'vps-sqlite',
        schemaVersion: VPS_SCHEMA_VERSION,
        migrationsAppliedToSource: [],
        tableCounts,
        totalRows,
        receiptsEmbeddedOrExtracted: extractedReceipts.length,
        missingReceiptKeys,
        reencryptedCount,
        rewrittenPanelUrls,
        pbkdf2AdminUsernames,
        convertedAdminPasswords,
        loopbackOrPrivatePanelUrls,
        foreignKeyViolations: fkRows.length,
        integrityOk: true,
        sha256: sha256Hex(outputBytes),
        outputSizeBytes: outputBytes.byteLength,
        warnings,
      },
    };
  } finally {
    db.close();
  }
}
