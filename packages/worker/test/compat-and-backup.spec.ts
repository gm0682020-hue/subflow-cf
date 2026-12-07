import zlib from 'node:zlib';
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createHttpApp } from '../src/api/app.js';
import { AppDeliveryService } from '../src/services/app-delivery.service.js';
import { BackupRestoreService } from '../src/services/backup-restore.service.js';
import { CompatService } from '../src/services/compat.service.js';
import { CopyService } from '../src/services/copy.service.js';
import { GuideService } from '../src/services/guide.service.js';
import { MetricsService } from '../src/services/metrics.service.js';
import { PanelManagerService } from '../src/services/panel.service.js';
import type { SubFlowCoreDO } from '../src/worker.js';
import { TEST_SECRET_32, buildWiredTestServices, createSamplePngBytes } from './helpers.js';

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = setCookieHeader.match(new RegExp(`${escaped}=([^;]+)`));
  return match?.[1] ?? null;
}

describe('Runtime Compatibility Layer, Backup Sequence Preservation & Portable Exports', () => {
  it('exposes /system/compat/status, converts password to portable scrypt, preserves provider_instances & sequences, and rejects raw .db cleanly', async () => {
    const id = env.SUBFLOW_CORE.idFromName('compat-runtime-isolated');
    const stub = env.SUBFLOW_CORE.get(id);

    const out = await runInDurableObject(stub, async (instance: SubFlowCoreDO, state) => {
      const wired = buildWiredTestServices(instance.sqlite, instance.db);
      const copyService = new CopyService(wired.settingsService);
      const metricsService = new MetricsService(instance.db);
      const appDeliveryService = new AppDeliveryService(wired.settingsService);
      const guideService = new GuideService(wired.settingsService);
      const panelManagerService = new PanelManagerService(
        instance.db,
        wired.registry,
        wired.settingsService,
        TEST_SECRET_32,
      );
      const backupRestoreService = new BackupRestoreService(
        instance.sqlite,
        instance.db,
        state.storage,
      );
      const compatService = new CompatService(
        instance.sqlite,
        instance.db,
        state.storage,
        wired.receiptStorage,
        TEST_SECRET_32,
      );

      // Save sample receipt image into DO receipt_blobs
      const pngKey = wired.receiptStorage.saveBuffer(createSamplePngBytes('compat-rcpt'));

      const mockBotWithWebhook = {
        ...wired.bot,
        isRunning: () => false,
      } as unknown as typeof wired.bot;

      const app = createHttpApp({
        services: {
          ...wired,
          bot: mockBotWithWebhook,
          appDeliveryService,
          guideService,
          panelManagerService,
          metricsService,
          backupRestoreService,
          compatService,
          miniappUrl: 'https://localhost',
        },
        copyService,
        metricsService,
        webhookPathSecret: 'wh_compat_secret_0123456789',
        webhookHeaderSecret: 'tg_compat_secret_0123456789',
        panelDomain: 'localhost',
        isProduction: false,
        trustProxyHeaders: false,
        serveStaticFrontends: 'false',
      });

      // 1. Login as seeded pbkdf2 admin
      const loginRes = await app.request('http://localhost/api/admin/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'fetch',
          Origin: 'http://localhost',
        },
        body: JSON.stringify({ username: 'admin', password: 'AdminStrongPassword123!' }),
      });
      const loginJson = (await loginRes.json()) as { csrfToken: string };
      const sessionTok = extractCookieValue(loginRes.headers.get('set-cookie'), 'sf_admin_session');
      const authHeaders = {
        Cookie: `sf_admin_session=${sessionTok}`,
        'x-requested-with': 'fetch',
        'x-csrf-token': loginJson.csrfToken,
        Origin: 'http://localhost',
      };

      // 2. Add a panel so provider_instances rows are present
      const panelRes = await app.request('http://localhost/api/admin/panels', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceKey: 'compat_panel_1',
          adapterType: 'solidlayer',
          displayName: 'Compat Test Panel',
          baseUrl: 'https://panel.compat-example.com',
          apiKey: 'secret-panel-api-key',
        }),
      });

      // 3. Compat status initially reports pbkdf2 admin (not VPS-ready)
      const statusBeforeRes = await app.request('http://localhost/api/admin/system/compat/status', {
        headers: { Cookie: `sf_admin_session=${sessionTok}` },
      });
      const statusBefore = (await statusBeforeRes.json()) as {
        compat: {
          adminAuth: { pbkdf2OnlyUsernames: string[]; vpsReady: boolean };
          panels: { totalPanels: number; undecryptableKeys: string[] };
          receipts: { storedInSqliteBlobs: number };
        };
      };

      // 4. Re-hash current admin password to dual-compatible scrypt format
      const rehashRes = await app.request('http://localhost/api/admin/system/compat/rehash-portable', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'AdminStrongPassword123!' }),
      });
      const rehashJson = (await rehashRes.json()) as { ok: boolean; format: string };

      const statusAfterRes = await app.request('http://localhost/api/admin/system/compat/status', {
        headers: { Cookie: `sf_admin_session=${sessionTok}` },
      });
      const statusAfter = (await statusAfterRes.json()) as {
        compat: {
          adminAuth: { pbkdf2OnlyUsernames: string[]; vpsReady: boolean };
          portableReady: boolean;
        };
      };

      // 5. Re-login using scrypt hash seamlessly on Cloudflare Worker
      const reloginRes = await app.request('http://localhost/api/admin/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-requested-with': 'fetch',
          Origin: 'http://localhost',
        },
        body: JSON.stringify({ username: 'admin', password: 'AdminStrongPassword123!' }),
      });

      // 6. Export portable archive
      const exportRes = await app.request(
        'http://localhost/api/admin/system/compat/export-portable',
        { headers: { Cookie: `sf_admin_session=${sessionTok}` } },
      );
      const gzipBytes = new Uint8Array(await exportRes.arrayBuffer());
      const envelope = JSON.parse(zlib.gunzipSync(gzipBytes).toString('utf8')) as {
        format: string;
        architecture: string;
        sequences: Record<string, number>;
        tables: Record<string, Array<Record<string, unknown>>>;
      };

      // 7. Restore that portable archive back via restore-upload
      const fdRestore = new FormData();
      fdRestore.append(
        'file',
        new Blob([gzipBytes], { type: 'application/gzip' }),
        'portable.subflow.json.gz',
      );
      const restoreOkRes = await app.request('http://localhost/api/admin/system/backups/restore-upload', {
        method: 'POST',
        headers: authHeaders,
        body: fdRestore,
      });
      const restoreOkJson = (await restoreOkRes.json()) as {
        ok: boolean;
        counts: { panels: number };
      };

      // 8. Uploading raw SQLite .db directly returns structured VPS_SQLITE_CONVERSION_REQUIRED
      const fakeSqliteHeader = Buffer.concat([
        Buffer.from('SQLite format 3\0', 'ascii'),
        Buffer.alloc(128, 0),
      ]);
      const fdRaw = new FormData();
      fdRaw.append('file', new Blob([fakeSqliteHeader]), 'vps-backup.db');
      const rawRes = await app.request('http://localhost/api/admin/system/backups/restore-upload', {
        method: 'POST',
        headers: authHeaders,
        body: fdRaw,
      });
      const rawJson = (await rawRes.json()) as { error: { code: string; message: string } };

      return {
        pngKey,
        loginStatus: loginRes.status,
        panelStatus: panelRes.status,
        statusBefore: statusBefore.compat,
        rehashStatus: rehashRes.status,
        rehashJson,
        statusAfter: statusAfter.compat,
        reloginStatus: reloginRes.status,
        exportStatus: exportRes.status,
        envelopeFormat: envelope.format,
        envelopeArch: envelope.architecture,
        hasPanelInExport: Boolean(
          envelope.tables.provider_instances?.some((p) => p.instance_key === 'compat_panel_1'),
        ),
        hasReceiptBlobInExport: Boolean(
          envelope.tables.receipt_blobs?.some((b) => b.file_key === pngKey),
        ),
        panelSeq: envelope.sequences.provider_instances ?? 0,
        restoreOkStatus: restoreOkRes.status,
        restoreOkJson,
        rawStatus: rawRes.status,
        rawJson,
      };
    });

    expect(out.loginStatus).toBe(200);
    expect(out.panelStatus).toBe(201);
    expect(out.statusBefore.adminAuth.pbkdf2OnlyUsernames).toContain('admin');
    expect(out.statusBefore.adminAuth.vpsReady).toBe(false);
    expect(out.statusBefore.panels.totalPanels).toBeGreaterThanOrEqual(1);
    expect(out.statusBefore.panels.undecryptableKeys).toEqual([]);
    expect(out.statusBefore.receipts.storedInSqliteBlobs).toBeGreaterThanOrEqual(1);

    expect(out.rehashStatus).toBe(200);
    expect(out.rehashJson).toEqual({ ok: true, format: 'scrypt' });
    expect(out.statusAfter.adminAuth.pbkdf2OnlyUsernames).toEqual([]);
    expect(out.statusAfter.adminAuth.vpsReady).toBe(true);
    expect(out.statusAfter.portableReady).toBe(true);
    expect(out.reloginStatus).toBe(200);

    expect(out.exportStatus).toBe(200);
    expect(out.envelopeFormat).toBe('subflow-cf-backup-v1');
    expect(out.envelopeArch).toBe('portable');
    expect(out.hasPanelInExport).toBe(true);
    expect(out.hasReceiptBlobInExport).toBe(true);
    expect(out.panelSeq).toBeGreaterThanOrEqual(1);

    expect(out.restoreOkStatus).toBe(200);
    expect(out.restoreOkJson.ok).toBe(true);
    expect(out.restoreOkJson.counts.panels).toBeGreaterThanOrEqual(1);

    expect(out.rawStatus).toBe(400);
    expect(out.rawJson.error.code).toBe('VPS_SQLITE_CONVERSION_REQUIRED');
    expect(out.rawJson.error.message).toContain('subflow-compat vps-to-cf');
  });
});
