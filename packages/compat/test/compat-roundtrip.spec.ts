import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyMigrationsUpTo,
  convertCloudflareToVps,
  convertVpsToCloudflare,
  decryptAtRest,
  encryptAtRest,
  hashPasswordPbkdf2,
  hashPasswordScrypt,
  inspectArtifact,
  openCompatSqlite,
  sha256Hex,
  syncLiveBridge,
  verifyPassword,
} from '../src/index.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const cleanupDirs: string[] = [];

function mkTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-compat-test-'));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@subflow/compat bidirectional VPS <-> Cloudflare database translator', () => {
  it.each(['node:sqlite', 'sql.js'] as const)(
    'performs lossless VPS -> CF -> VPS -> CF round-trip conversion using %s engine',
    async (engine) => {
      const workDir = mkTempDir();
      const vpsReceiptsDir = path.join(workDir, 'vps-receipts');
      const vpsDbPath = path.join(workDir, 'vps-source.db');
      const cfArchivePath = path.join(workDir, 'migrated.subflow.json.gz');
      const roundTripVpsDbPath = path.join(workDir, 'vps-restored.db');
      const roundTripReceiptsDir = path.join(workDir, 'vps-restored-receipts');

      fs.mkdirSync(vpsReceiptsDir, { recursive: true });
      const receiptFilename = 'receipt-test-001.png';
      fs.writeFileSync(path.join(vpsReceiptsDir, receiptFilename), PNG_1X1);

      const vpsKey = 'vps-encryption-key-secret-32chars!';
      const cfKey = 'cf-edge-encryption-secret-32chars!';
      const now = Date.now();

      // 1. Seed an authentic older VPS SQLite DB (0000..0010, leaving 0011..0013 pending upgrade)
      const vpsDb = await openCompatSqlite({ engine });
      try {
        applyMigrationsUpTo(vpsDb, { maxPrefix: '0010', recordDrizzleShaHash: true });
        vpsDb.run(
          `INSERT INTO users (id, username, first_name, wallet_balance, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [900101, 'reza_vps', 'رضا', 250000, now, now],
        );
        vpsDb.run(
          `INSERT INTO admin_users (id, username, password_hash, is_active, totp_secret_enc, created_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
          [
            1,
            'vps_admin',
            hashPasswordScrypt('VpsStrongPass123!'),
            encryptAtRest('JBSWY3DPEHPK3PXP', vpsKey),
            now,
          ],
        );
        vpsDb.run(
          `INSERT INTO provider_instances (id, instance_key, adapter_type, display_name, base_url, credentials_enc, config_json, is_enabled, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, '{}', 1, 0, ?, ?)`,
          [
            7,
            'sanaei_main',
            'sanaei',
            'Sanaei Local',
            'http://127.0.0.1:2053',
            encryptAtRest(JSON.stringify({ username: 'panelu', password: 'panelp' }), vpsKey),
            now,
            now,
          ],
        );
        vpsDb.run(
          `INSERT INTO products (id, name, description, provider_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [3, 'VIP 30D', 'desc', 'sanaei_main', now, now],
        );
        vpsDb.run(
          `INSERT INTO orders (id, user_id, order_type, product_id, provider_key, amount_toman, payment_method, status, idempotency_key, created_at, updated_at)
           VALUES (?, ?, 'purchase', ?, 'sanaei_main', 250000, 'card_to_card', 'completed', 'idem-42', ?, ?)`,
          [42, 900101, 3, now, now],
        );
        vpsDb.run(
          `INSERT INTO receipts (id, user_id, purpose, order_id, amount_toman, image_path, status, created_at)
           VALUES (?, ?, 'order_payment', ?, 250000, ?, 'approved', ?)`,
          [19, 900101, 42, receiptFilename, now],
        );
        vpsDb.run(
          `INSERT INTO campaigns (id, title, message_text, status, created_at)
           VALUES (?, ?, ?, 'completed', ?)`,
          [5, 'Spring Promo', '<b>Hello</b>', now],
        );
        vpsDb.run(
          `INSERT INTO settings (key, value_json, updated_at) VALUES ('brand', '{"appName":"SubFlow"}', ?)`,
          [now],
        );
        vpsDb.run(
          `INSERT INTO audit_logs (id, admin_user_id, action, target_type, target_id, payload_json, created_at)
           VALUES (11, 1, 'vps.seed', 'system', '1', '{}', ?)`,
          [now],
        );

        fs.writeFileSync(vpsDbPath, vpsDb.exportBytes());
      } finally {
        vpsDb.close();
      }

      // Inspect source VPS DB
      const vpsInspect = await inspectArtifact({
        inputPath: vpsDbPath,
        receiptsDir: vpsReceiptsDir,
        appEncryptionKey: vpsKey,
        engine,
      });
      expect(vpsInspect.architecture).toBe('vps-sqlite');
      expect(vpsInspect.migrationsCount).toBe(11);
      expect(vpsInspect.receipts.availableCount).toBe(1);
      expect(vpsInspect.panels.decryptionOk).toBe(true);
      expect(vpsInspect.panels.loopbackOrPrivateUrls).toHaveLength(1);

      // 2. Convert VPS -> Cloudflare (.subflow.json.gz)
      const vpsToCf = await convertVpsToCloudflare({
        inputPath: vpsDbPath,
        outputPath: cfArchivePath,
        receiptsDir: vpsReceiptsDir,
        fromEncryptionKey: vpsKey,
        toEncryptionKey: cfKey,
        panelUrlMap: { 'http://127.0.0.1:2053': 'https://panel.public.example' },
        engine,
      });

      expect(vpsToCf.report.migrationsAppliedToSource).toEqual([
        '0011_renewal_idempotency_checkpoint',
        '0012_trial_quotas_and_provider_rules',
        '0013_pre_purchase_messages',
        '0015_instant_delivery_trust_clawback',
        '0016_panel_service_pricing',
      ]);
      expect(vpsToCf.report.receiptsEmbeddedOrExtracted).toBe(1);
      expect(vpsToCf.report.missingReceiptKeys).toEqual([]);
      expect(vpsToCf.report.reencryptedCount).toBe(2);
      expect(vpsToCf.report.loopbackOrPrivatePanelUrls).toEqual([]);
      expect(vpsToCf.envelope.tables.provider_instances?.[0]?.base_url).toBe('https://panel.public.example');
      expect(vpsToCf.envelope.tables.campaigns).toHaveLength(1);
      expect(vpsToCf.envelope.sequences?.orders).toBeGreaterThanOrEqual(42);

      // Simulate CF-side mutation: add a pbkdf2 admin user before exporting back to VPS
      const mutatedEnvelope = JSON.parse(
        zlib.gunzipSync(fs.readFileSync(cfArchivePath)).toString('utf8'),
      );
      mutatedEnvelope.tables.admin_users.push({
        id: 2,
        username: 'cf_operator',
        password_hash: hashPasswordPbkdf2('CfPassword999!'),
        telegram_user_id: null,
        is_active: 1,
        totp_secret_enc: null,
        totp_enabled: 0,
        last_used_totp_step: null,
        recovery_codes_json: null,
        failed_login_count: 0,
        locked_until: null,
        created_at: now + 1000,
      });
      const mutatedGzip = zlib.gzipSync(Buffer.from(JSON.stringify(mutatedEnvelope), 'utf8'));

      // 3. Convert Cloudflare -> VPS (.db + extracted receipts + scrypt reset for cf_operator)
      const cfToVps = await convertCloudflareToVps({
        inputBytes: mutatedGzip,
        outputPath: roundTripVpsDbPath,
        outReceiptsDir: roundTripReceiptsDir,
        fromEncryptionKey: cfKey,
        toEncryptionKey: vpsKey,
        panelUrlMap: { 'https://panel.public.example': 'http://127.0.0.1:2053' },
        resetAdminPasswords: { cf_operator: 'SharedVpsPass888!' },
        engine,
      });

      expect(cfToVps.report.integrityOk).toBe(true);
      expect(cfToVps.report.foreignKeyViolations).toBe(0);
      expect(cfToVps.report.receiptsEmbeddedOrExtracted).toBe(1);
      expect(cfToVps.report.convertedAdminPasswords).toEqual(['cf_operator']);
      expect(cfToVps.report.pbkdf2AdminUsernames).toEqual([]);

      // Extracted receipt PNG matches original byte-for-byte
      const extractedImg = fs.readFileSync(path.join(roundTripReceiptsDir, receiptFilename));
      expect(sha256Hex(extractedImg)).toBe(sha256Hex(PNG_1X1));

      // Inspect restored VPS SQLite directly
      const restoredDb = await openCompatSqlite({ filePath: roundTripVpsDbPath, engine });
      try {
        // CF-only tables must NOT pollute VPS DB
        const cfBlobTable = restoredDb.get<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='receipt_blobs'",
        );
        expect(cfBlobTable).toBeUndefined();

        // Migrations are strictly 0000..0013 + 0015 (15 shared entries, excluding 0014_cloudflare_storage)
        const migCount = restoredDb.get<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"',
        );
        expect(Number(migCount?.cnt ?? 0)).toBe(16);

        // Panel creds re-encrypted back to vpsKey and URL rewritten back to loopback
        const panel = restoredDb.get<{ base_url: string; credentials_enc: string }>(
          'SELECT base_url, credentials_enc FROM provider_instances WHERE id = 7',
        );
        expect(panel?.base_url).toBe('http://127.0.0.1:2053');
        expect(JSON.parse(decryptAtRest(panel!.credentials_enc, vpsKey))).toEqual({
          username: 'panelu',
          password: 'panelp',
        });

        // Both original vps_admin and newly re-hashed cf_operator authenticate in scrypt format!
        const admins = restoredDb.all<{ username: string; password_hash: string }>(
          'SELECT username, password_hash FROM admin_users ORDER BY id ASC',
        );
        expect(verifyPassword('VpsStrongPass123!', admins[0]!.password_hash)).toBe(true);
        expect(admins[1]!.password_hash.startsWith('pbkdf2$')).toBe(false);
        expect(verifyPassword('SharedVpsPass888!', admins[1]!.password_hash)).toBe(true);

        // Immutability triggers on audit_logs recreated accurately
        expect(() => {
          restoredDb.run("UPDATE audit_logs SET action = 'tamper' WHERE id = 11");
        }).toThrow();

        // Autoincrement IDs stay strictly monotonic past 42
        restoredDb.run(
          `INSERT INTO orders (user_id, order_type, product_id, provider_key, amount_toman, payment_method, status, idempotency_key, created_at, updated_at)
           VALUES (900101, 'purchase', 3, 'sanaei_main', 1000, 'wallet', 'completed', 'idem-43', ?, ?)`,
          [now + 2000, now + 2000],
        );
        const latestOrder = restoredDb.get<{ id: number }>('SELECT MAX(id) AS id FROM orders');
        expect(Number(latestOrder?.id ?? 0)).toBe(43);
        fs.writeFileSync(roundTripVpsDbPath, restoredDb.exportBytes());
      } finally {
        restoredDb.close();
      }

      // 4. Switch BACK VPS -> CF cleanly once more to prove continuous two-way portability
      const secondCfPass = await convertVpsToCloudflare({
        inputPath: roundTripVpsDbPath,
        receiptsDir: roundTripReceiptsDir,
        engine,
      });
      expect(secondCfPass.report.tableCounts.orders).toBe(2);
      expect(secondCfPass.report.receiptsEmbeddedOrExtracted).toBe(1);
      expect(secondCfPass.report.migrationsAppliedToSource).toEqual([]);
    },
  );

  it('bridges live HTTP VPS -> CF download, receipt fetch, and target restore-upload', async () => {
    const workDir = mkTempDir();
    const vpsDb = await openCompatSqlite({ engine: 'node:sqlite' });
    let vpsBytes: Uint8Array;
    try {
      applyMigrationsUpTo(vpsDb, { maxPrefix: '0015', excludeTags: ['0014_cloudflare_storage'] });
      const now = Date.now();
      vpsDb.run(
        `INSERT INTO users (id, username, wallet_balance, created_at, updated_at) VALUES (555, 'http_user', 10000, ?, ?)`,
        [now, now],
      );
      vpsDb.run(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('brand', '{"appName":"BridgeTest"}', ?)`,
        [now],
      );
      vpsDb.run(
        `INSERT INTO receipts (id, user_id, purpose, amount_toman, image_path, status, created_at)
         VALUES (77, 555, 'wallet_topup', 10000, 'live-rcpt.png', 'pending', ?)`,
        [now],
      );
      vpsBytes = vpsDb.exportBytes();
    } finally {
      vpsDb.close();
    }

    let uploadedEnvelopeBytes: Uint8Array | null = null;
    vi.stubGlobal('fetch', async (urlInput: string | URL, init?: RequestInit) => {
      const url = String(urlInput);
      const headers = new Headers(init?.headers);

      if (url.endsWith('/api/admin/login')) {
        expect(headers.get('x-requested-with')).toBe('fetch');
        return new Response(
          JSON.stringify({
            admin: { id: 1, username: 'admin' },
            csrfToken: url.includes('src-vps') ? 'src-csrf' : 'dst-csrf',
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Set-Cookie': url.includes('src-vps') ? 'sf_admin_session=src-tok; Path=/' : 'sf_admin_session=dst-tok; Path=/',
            },
          },
        );
      }
      if (url.endsWith('/api/admin/system/backup/download')) {
        return new Response(Uint8Array.from(vpsBytes), { status: 200 });
      }
      if (url.includes('/api/admin/receipts?')) {
        return new Response(
          JSON.stringify({ receipts: [{ id: 77, imagePath: 'live-rcpt.png' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/admin/receipts/77/image')) {
        return new Response(Uint8Array.from(PNG_1X1), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('/api/admin/system/backups/restore-upload')) {
        expect(headers.get('x-csrf-token')).toBe('dst-csrf');
        const fd = init?.body as FormData;
        const f = fd.get('file') as File;
        uploadedEnvelopeBytes = new Uint8Array(await f.arrayBuffer());
        return new Response(JSON.stringify({ ok: true, restored: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const outBackupPath = path.join(workDir, 'bridge-out.subflow.json.gz');
    const result = await syncLiveBridge({
      direction: 'vps-to-cf',
      source: { baseUrl: 'https://src-vps.example.com', username: 'admin', password: 'pw' },
      target: { baseUrl: 'https://dst-cf.example.com', username: 'admin', password: 'pw' },
      outBackupPath,
      engine: 'node:sqlite',
    });

    expect(result.report.receiptsEmbeddedOrExtracted).toBe(1);
    expect(result.restoreResponse).toEqual({ ok: true, restored: true });
    expect(uploadedEnvelopeBytes).not.toBeNull();

    const restoredInspect = await inspectArtifact({ inputBytes: uploadedEnvelopeBytes! });
    expect(restoredInspect.architecture).toBe('cloudflare-snapshot');
    expect(restoredInspect.receipts.availableCount).toBe(1);
  });
});
