import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { adminUsers, auditLogs, users } from '../src/db/schema.js';
import { receiptBlobs } from '../src/db/cloudflare-schema.js';
import { runImmediateTx } from '../src/db/durable-sqlite-adapter.js';
import { generateQrPngBuffer, generateQrSvg } from '../src/platform/qr.js';
import { ReceiptStorage } from '../src/platform/receipt-storage.js';
import { CloudflareBackupService } from '../src/platform/backup-restore.js';
import { resolveAndValidateSafeUrl } from '../src/providers/http-helpers.js';
import { SubFlowCoreDO } from '../src/worker.js';

describe('Cloudflare Workers & DO SQLite platform adapters', () => {
  it('runs all 15 migrations, enforces triggers/constraints, and returns .changes accurately', async () => {
    const id = env.SUBFLOW_CORE.idFromName('smoke-singleton');
    const stub = env.SUBFLOW_CORE.get(id);

    const result = await runInDurableObject(stub, async (instance: SubFlowCoreDO) => {
      const { db, sqlite } = instance;
      const now = Date.now();

      const tables = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all<{ name: string }>()
        .map((r) => r.name);

      const triggers = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
        .all<{ name: string }>()
        .map((r) => r.name);

      const insertedUser = runImmediateTx(sqlite, db, (txDb) => {
        return txDb
          .insert(users)
          .values({
            id: 10001,
            username: 'ali_test',
            firstName: 'علی',
            walletBalance: 50000,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
      });

      const updRes = db
        .update(users)
        .set({ walletBalance: 75000, updatedAt: now + 1 })
        .where(eq(users.id, 10001))
        .run();

      const missRes = db
        .update(users)
        .set({ walletBalance: 1000 })
        .where(eq(users.id, 99999))
        .run();

      db.insert(auditLogs)
        .values({
          adminUserId: null,
          action: 'smoke.test',
          targetType: 'system',
          targetId: '1',
          payloadJson: '{}',
          createdAt: now,
        })
        .run();

      let auditUpdateBlocked = false;
      try {
        sqlite.prepare("UPDATE audit_logs SET action = 'tampered' WHERE target_id = '1'").run();
      } catch {
        auditUpdateBlocked = true;
      }

      let walletNegativeBlocked = false;
      try {
        db.update(users)
          .set({ walletBalance: -1 })
          .where(eq(users.id, insertedUser!.id))
          .run();
      } catch {
        walletNegativeBlocked = true;
      }

      const sampleBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
      db.insert(receiptBlobs)
        .values({
          fileKey: 'rcpt-test.png',
          mime: 'image/png',
          sizeBytes: sampleBytes.byteLength,
          sha256: 'abc',
          data: Buffer.from(sampleBytes),
          createdAt: now,
        })
        .run();
      const loadedBlob = db
        .select()
        .from(receiptBlobs)
        .where(eq(receiptBlobs.fileKey, 'rcpt-test.png'))
        .get();

      const pageCount = Number(sqlite.pragma('page_count', { simple: true }) ?? 0);
      const quickCheck = sqlite.pragma('quick_check', { simple: true });
      const journalMode = sqlite.pragma('journal_mode', { simple: true });

      let rolledBackProperly = false;
      try {
        runImmediateTx(sqlite, db, (txDb) => {
          txDb
            .insert(adminUsers)
            .values({
              username: 'should_rollback',
              passwordHash: 'x',
              createdAt: now,
            })
            .run();
          throw new Error('force-rollback');
        });
      } catch {
        const afterRollback = db
          .select({ cnt: sql<number>`count(*)` })
          .from(adminUsers)
          .where(eq(adminUsers.username, 'should_rollback'))
          .get();
        rolledBackProperly = Number(afterRollback?.cnt ?? 1) === 0;
      }

      return {
        tablesCount: tables.length,
        hasReceiptBlobs: tables.includes('receipt_blobs'),
        hasAuditTrigger: triggers.includes('trg_audit_logs_no_update'),
        updChanges: updRes.changes,
        missChanges: missRes.changes,
        auditUpdateBlocked,
        walletNegativeBlocked,
        blobBytes: loadedBlob ? new Uint8Array(loadedBlob.data).byteLength : 0,
        pageCount,
        quickCheck,
        journalMode,
        rolledBackProperly,
      };
    });

    expect(result.hasReceiptBlobs).toBe(true);
    expect(result.hasAuditTrigger).toBe(true);
    expect(result.updChanges).toBe(1);
    expect(result.missChanges).toBe(0);
    expect(result.auditUpdateBlocked).toBe(true);
    expect(result.walletNegativeBlocked).toBe(true);
    expect(result.blobBytes).toBe(8);
    expect(result.pageCount).toBeGreaterThan(0);
    expect(result.quickCheck).toBe('ok');
    expect(result.rolledBackProperly).toBe(true);
  });

  it('generates crisp PNG and SVG QR codes, stores receipts, and creates/restores backups', async () => {
    const svg = generateQrSvg('vless://uuid@example.com:443#SubFlow');
    const png = generateQrPngBuffer('vless://uuid@example.com:443#SubFlow');
    expect(svg).toContain('<svg');
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const id = env.SUBFLOW_CORE.idFromName('adapter-test');
    const stub = env.SUBFLOW_CORE.get(id);

    const out = await runInDurableObject(stub, async (instance: SubFlowCoreDO, state) => {
      const storage = new ReceiptStorage(instance.db);
      const validPng = generateQrPngBuffer('receipt-sample', { width: 64 });
      const key = storage.saveBuffer(validPng);
      const loaded = await storage.readBytes(key);

      // Seed a user, snapshot backup, mutate user, then restore snapshot!
      const now = Date.now();
      instance.db
        .insert(users)
        .values({
          id: 55501,
          username: 'backup_user',
          walletBalance: 90000,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const backupSvc = new CloudflareBackupService(instance.sqlite, instance.db, state.storage);
      const { meta, gzipBytes } = await backupSvc.createSnapshot('test-point');

      instance.db
        .update(users)
        .set({ walletBalance: 1000 })
        .where(eq(users.id, 55501))
        .run();

      const staged = await backupSvc.stageRestore(gzipBytes, meta.filename);
      const committed = await backupSvc.commitRestore(staged.token);
      const restoredUser = instance.db.select().from(users).where(eq(users.id, 55501)).get();

      return {
        receiptMatch: Boolean(loaded && loaded.bytes.byteLength === validPng.byteLength),
        restoredBalance: restoredUser?.walletBalance ?? -1,
        restoredRows: committed.restoredRows,
      };
    });

    expect(out.receiptMatch).toBe(true);
    expect(out.restoredBalance).toBe(90000);
    expect(out.restoredRows).toBeGreaterThanOrEqual(2);
  });

  it('blocks SSRF targets in Workers http-helpers and allows public IPs', async () => {
    await expect(resolveAndValidateSafeUrl('http://127.0.0.1:8080/api')).rejects.toThrow();
    await expect(resolveAndValidateSafeUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(
      resolveAndValidateSafeUrl('https://panel.example.com/api', {
        lookup: async () => [{ address: '10.0.0.5', family: 4 }],
      })
    ).rejects.toThrow();
    const ok = await resolveAndValidateSafeUrl('https://panel.example.com/api', {
      lookup: async () => [{ address: '1.1.1.1', family: 4 }],
    });
    expect(ok.addresses[0]?.address).toBe('1.1.1.1');
  });

  it('supports node:crypto scryptSync and node:zlib inside workerd', () => {
    const t0 = Date.now();
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync('AdminPass123!', salt, 64);
    const scryptMs = Date.now() - t0;
    const deflated = zlib.deflateSync(Buffer.from('subflow-png-scanline'));

    expect(derived.byteLength).toBe(64);
    expect(deflated.byteLength).toBeGreaterThan(4);
    expect(scryptMs).toBeLessThan(2000);
  });
});
