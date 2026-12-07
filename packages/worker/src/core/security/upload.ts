import crypto from 'node:crypto';
import { ReceiptStorage } from '../../platform/receipt-storage.js';

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MiB

export type ImageExtension = 'jpg' | 'png' | 'webp';

export function detectImageExtension(buf: Uint8Array): ImageExtension | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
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
  // WEBP: RIFF....WEBP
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

export function extToMime(ext: ImageExtension): string {
  switch (ext) {
    case 'jpg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
  }
}

export function isValidReceiptFileKey(fileName: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,120}$/.test(fileName) && !fileName.includes('..');
}

export function generateReceiptFileKey(ext: ImageExtension): string {
  return `rcpt-${crypto.randomBytes(16).toString('hex')}.${ext}`;
}

export function saveReceiptImageBuffer(storage: ReceiptStorage, buf: Uint8Array): string {
  return storage.saveBuffer(buf);
}

export function removeReceiptImageSafe(storage: ReceiptStorage, fileName: string | null): void {
  storage.delete(fileName);
}
