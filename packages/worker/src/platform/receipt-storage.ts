import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { receiptBlobs } from '../db/cloudflare-schema.js';
import type { AppDatabase } from '../db/durable-sqlite-adapter.js';
import {
  MAX_RECEIPT_BYTES,
  detectImageExtension,
  extToMime,
  generateReceiptFileKey,
  isValidReceiptFileKey,
} from '../core/security/upload.js';

export interface StoredReceiptResult {
  bytes: Uint8Array;
  mime: string;
}

/**
 * Dual-mode Cloudflare receipt image storage:
 * 1) Stores synchronously inside DO SQLite `receipt_blobs` so transactionSync invariants
 *    stay 100% atomic with zero external filesystem dependencies.
 * 2) When an R2 bucket binding (`RECEIPTS_BUCKET`) is configured, mirrors uploads and
 *    deletes asynchronously via `waitUntil`, and falls back to R2 on read if missing in SQLite.
 */
export class ReceiptStorage {
  constructor(
    private readonly db: AppDatabase,
    private readonly bucket?: R2Bucket,
    private readonly waitUntil?: (promise: Promise<unknown>) => void
  ) {}

  get hasR2(): boolean {
    return Boolean(this.bucket);
  }

  saveBuffer(buf: Uint8Array): string {
    if (buf.byteLength === 0 || buf.byteLength > MAX_RECEIPT_BYTES) {
      throw new Error(`Invalid receipt file size: ${buf.byteLength} bytes`);
    }
    const ext = detectImageExtension(buf);
    if (!ext) {
      throw new Error('Invalid image file magic bytes (expected JPEG, PNG, or WEBP)');
    }

    const mime = extToMime(ext);
    const fileKey = generateReceiptFileKey(ext);
    const copy = Uint8Array.from(buf);
    const sha256 = crypto.createHash('sha256').update(copy).digest('hex');

    this.db
      .insert(receiptBlobs)
      .values({
        fileKey,
        mime,
        sizeBytes: copy.byteLength,
        sha256,
        data: Buffer.from(copy),
        createdAt: Date.now(),
      })
      .run();

    if (this.bucket && this.waitUntil) {
      const r2Key = `receipts/${fileKey}`;
      this.waitUntil(
        this.bucket
          .put(r2Key, copy, {
            httpMetadata: { contentType: mime },
            customMetadata: { sha256 },
          })
          .catch(() => {
            // DO SQLite copy remains authoritative even if optional R2 mirror fails
          })
      );
    }

    return fileKey;
  }

  readBytesSync(fileKey: string | null | undefined): StoredReceiptResult | null {
    if (!fileKey || !isValidReceiptFileKey(fileKey)) return null;
    const row = this.db
      .select()
      .from(receiptBlobs)
      .where(eq(receiptBlobs.fileKey, fileKey))
      .get();
    if (!row) return null;
    return {
      bytes: new Uint8Array(row.data),
      mime: row.mime,
    };
  }

  async readBytes(fileKey: string | null | undefined): Promise<StoredReceiptResult | null> {
    const local = this.readBytesSync(fileKey);
    if (local) return local;
    if (!fileKey || !isValidReceiptFileKey(fileKey) || !this.bucket) return null;

    const obj = await this.bucket.get(`receipts/${fileKey}`);
    if (!obj) return null;
    const arr = new Uint8Array(await obj.arrayBuffer());
    const ext = detectImageExtension(arr);
    const mime = obj.httpMetadata?.contentType ?? (ext ? extToMime(ext) : 'image/jpeg');
    return { bytes: arr, mime };
  }

  delete(fileKey: string | null | undefined): void {
    if (!fileKey || !isValidReceiptFileKey(fileKey)) return;
    this.db.delete(receiptBlobs).where(eq(receiptBlobs.fileKey, fileKey)).run();

    if (this.bucket && this.waitUntil) {
      this.waitUntil(
        this.bucket.delete(`receipts/${fileKey}`).catch(() => {
          // Best-effort mirror cleanup
        })
      );
    }
  }
}
