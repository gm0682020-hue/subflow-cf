import fs from 'node:fs';
import path from 'node:path';
import {
  convertCloudflareToVps,
  convertVpsToCloudflare,
  type ConversionReport,
} from './converter.js';
import { normalizeReceiptFileKey } from './schema-map.js';
import type { PreferredEngine } from './sqlite-driver.js';

export interface AdminEndpointCredentials {
  baseUrl: string;
  username: string;
  password: string;
  totpCode?: string;
}

export interface LiveBridgeOptions {
  direction: 'vps-to-cf' | 'cf-to-vps';
  source: AdminEndpointCredentials;
  target: AdminEndpointCredentials;
  receiptsDir?: string;
  outReceiptsDir?: string;
  outBackupPath?: string;
  fetchReceiptsOverHttp?: boolean;
  fromEncryptionKey?: string;
  toEncryptionKey?: string;
  panelUrlMap?: Record<string, string>;
  resetAdminPasswords?: Record<string, string>;
  clearSessions?: boolean;
  dryRun?: boolean;
  migrationsDir?: string;
  engine?: PreferredEngine;
}

export class SubFlowAdminClient {
  private readonly baseUrl: string;
  private readonly origin: string;
  private cookieHeader = '';
  private csrfToken = '';

  constructor(baseUrl: string) {
    const clean = baseUrl.trim().replace(/\/+$/, '');
    const parsed = new URL(clean);
    this.baseUrl = `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
    this.origin = parsed.origin;
  }

  private captureCookies(res: Response): void {
    const hdrs = res.headers as unknown as { getSetCookie?: () => string[] };
    const cookies =
      typeof hdrs.getSetCookie === 'function'
        ? hdrs.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];
    if (cookies.length === 0) return;

    const jar = new Map<string, string>();
    for (const part of this.cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      jar.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
    for (const line of cookies) {
      const first = line.split(';')[0] ?? '';
      const idx = first.indexOf('=');
      if (idx <= 0) continue;
      jar.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
    }
    this.cookieHeader = Array.from(jar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Origin: this.origin,
      Referer: `${this.origin}/panel/`,
      'X-Requested-With': 'fetch',
      ...(this.cookieHeader ? { Cookie: this.cookieHeader } : {}),
      ...(this.csrfToken ? { 'X-CSRF-Token': this.csrfToken } : {}),
      ...extra,
    };
  }

  async login(username: string, password: string, totpCode?: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ username, password }),
    });
    this.captureCookies(res);
    const body = (await res.json().catch(() => ({}))) as {
      totpRequired?: boolean;
      challengeToken?: string;
      csrfToken?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(`Login failed at ${this.baseUrl}: ${body.error?.message ?? res.statusText}`);
    }

    if (body.totpRequired) {
      if (!totpCode || !body.challengeToken) {
        throw new Error(`TOTP 2FA required at ${this.baseUrl}; provide totpCode.`);
      }
      const totpRes = await fetch(`${this.baseUrl}/api/admin/login/totp`, {
        method: 'POST',
        headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ challengeToken: body.challengeToken, code: totpCode }),
      });
      this.captureCookies(totpRes);
      const totpBody = (await totpRes.json().catch(() => ({}))) as {
        csrfToken?: string;
        error?: { message?: string };
      };
      if (!totpRes.ok || !totpBody.csrfToken) {
        throw new Error(`TOTP verification failed at ${this.baseUrl}: ${totpBody.error?.message ?? totpRes.statusText}`);
      }
      this.csrfToken = totpBody.csrfToken;
      return;
    }

    if (!body.csrfToken) {
      throw new Error(`Login at ${this.baseUrl} did not return csrfToken.`);
    }
    this.csrfToken = body.csrfToken;
  }

  async downloadBackup(): Promise<{ bytes: Uint8Array; filename: string }> {
    const res = await fetch(`${this.baseUrl}/api/admin/system/backup/download`, {
      method: 'GET',
      headers: this.buildHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Backup download failed at ${this.baseUrl} (HTTP ${res.status})`);
    }
    const disp = res.headers.get('content-disposition') ?? '';
    const m = disp.match(/filename="([^"]+)"/i);
    const filename = m?.[1] ?? 'backup.bin';
    const arr = new Uint8Array(await res.arrayBuffer());
    return { bytes: arr, filename };
  }

  async downloadPortableArchive(): Promise<{ bytes: Uint8Array; filename: string }> {
    const res = await fetch(`${this.baseUrl}/api/admin/system/compat/export-portable`, {
      method: 'GET',
      headers: this.buildHeaders(),
    });
    if (res.status === 404) {
      return this.downloadBackup();
    }
    if (!res.ok) {
      throw new Error(`Portable archive export failed at ${this.baseUrl} (HTTP ${res.status})`);
    }
    const disp = res.headers.get('content-disposition') ?? '';
    const m = disp.match(/filename="([^"]+)"/i);
    const filename = m?.[1] ?? 'portable.subflow.json.gz';
    return { bytes: new Uint8Array(await res.arrayBuffer()), filename };
  }

  async fetchAllReceiptImages(): Promise<Map<string, { bytes: Uint8Array; mime: string }>> {
    const map = new Map<string, { bytes: Uint8Array; mime: string }>();
    let offset = 0;
    const limit = 200;

    while (true) {
      const res = await fetch(`${this.baseUrl}/api/admin/receipts?limit=${limit}&offset=${offset}`, {
        method: 'GET',
        headers: this.buildHeaders(),
      });
      if (!res.ok) break;
      const body = (await res.json().catch(() => ({}))) as {
        receipts?: Array<{ id: number; imagePath?: string | null }>;
      };
      const items = body.receipts ?? [];
      for (const r of items) {
        if (!r.imagePath) continue;
        const imgRes = await fetch(`${this.baseUrl}/api/admin/receipts/${r.id}/image`, {
          method: 'GET',
          headers: this.buildHeaders(),
        });
        if (!imgRes.ok) continue;
        const mime = imgRes.headers.get('content-type') ?? 'image/jpeg';
        const arr = new Uint8Array(await imgRes.arrayBuffer());
        const key = normalizeReceiptFileKey(r.imagePath) ?? r.imagePath;
        map.set(key, { bytes: arr, mime });
        if (key !== r.imagePath) {
          map.set(r.imagePath, { bytes: arr, mime });
        }
      }
      if (items.length < limit) break;
      offset += limit;
    }

    return map;
  }

  async uploadRestoreBackup(bytes: Uint8Array, filename: string): Promise<Record<string, unknown>> {
    const fd = new FormData();
    const copy = Uint8Array.from(bytes);
    fd.append('file', new Blob([copy], { type: 'application/octet-stream' }), filename);
    const res = await fetch(`${this.baseUrl}/api/admin/system/backups/restore-upload`, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: fd,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(`Target restore-upload failed (${this.baseUrl}): ${body.error?.message ?? res.statusText}`);
    }
    return body;
  }
}

export async function syncLiveBridge(opts: LiveBridgeOptions): Promise<{
  report: ConversionReport;
  restoreResponse: Record<string, unknown> | null;
}> {
  const srcClient = new SubFlowAdminClient(opts.source.baseUrl);
  await srcClient.login(opts.source.username, opts.source.password, opts.source.totpCode);

  if (opts.direction === 'vps-to-cf') {
    const dl = await srcClient.downloadBackup();
    const fetchedReceipts =
      opts.fetchReceiptsOverHttp !== false ? await srcClient.fetchAllReceiptImages() : undefined;

    const converted = await convertVpsToCloudflare({
      inputBytes: dl.bytes,
      outputPath: opts.outBackupPath,
      receiptsDir: opts.receiptsDir,
      fetchedReceipts,
      fromEncryptionKey: opts.fromEncryptionKey,
      toEncryptionKey: opts.toEncryptionKey,
      panelUrlMap: opts.panelUrlMap,
      clearSessions: opts.clearSessions,
      migrationsDir: opts.migrationsDir,
      engine: opts.engine,
    });

    if (opts.dryRun) {
      return { report: converted.report, restoreResponse: null };
    }

    const dstClient = new SubFlowAdminClient(opts.target.baseUrl);
    await dstClient.login(opts.target.username, opts.target.password, opts.target.totpCode);
    const restoreResponse = await dstClient.uploadRestoreBackup(
      converted.gzipBytes,
      converted.filename,
    );
    return { report: converted.report, restoreResponse };
  }

  const dl = await srcClient.downloadPortableArchive();
  const converted = await convertCloudflareToVps({
    inputBytes: dl.bytes,
    outputPath: opts.outBackupPath,
    outReceiptsDir: opts.outReceiptsDir,
    fromEncryptionKey: opts.fromEncryptionKey,
    toEncryptionKey: opts.toEncryptionKey,
    panelUrlMap: opts.panelUrlMap,
    resetAdminPasswords: opts.resetAdminPasswords,
    clearSessions: opts.clearSessions,
    migrationsDir: opts.migrationsDir,
    engine: opts.engine,
  });

  if (opts.dryRun) {
    return { report: converted.report, restoreResponse: null };
  }

  const dstClient = new SubFlowAdminClient(opts.target.baseUrl);
  await dstClient.login(opts.target.username, opts.target.password, opts.target.totpCode);
  const outName = opts.outBackupPath
    ? path.basename(opts.outBackupPath)
    : `subflow-vps-${Date.now()}.db`;
  const restoreResponse = await dstClient.uploadRestoreBackup(converted.outputBytes, outName);

  if (converted.extractedReceipts.length > 0 && !opts.outReceiptsDir) {
    const outTmp = path.resolve(`subflow-extracted-receipts-${Date.now()}`);
    fs.mkdirSync(outTmp, { recursive: true });
    for (const item of converted.extractedReceipts) {
      fs.writeFileSync(path.join(outTmp, item.fileKey), item.bytes, { mode: 0o600 });
    }
    converted.report.warnings.push(
      `Extracted ${converted.extractedReceipts.length} receipt images locally to ${outTmp}; copy them into your VPS RECEIPTS_DIR.`,
    );
  }

  return { report: converted.report, restoreResponse };
}
