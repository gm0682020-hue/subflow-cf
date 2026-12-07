import zlib from 'node:zlib';
import { encode, renderSVG } from 'uqr';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = (CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const out = new Uint8Array(4 + 4 + len + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  view.setUint32(8 + len, crc, false);
  return out;
}

function encodeGrayscalePng(width: number, height: number, pixels: Uint8Array): Buffer {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // color type: grayscale
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  const stride = width + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type 0 (None)
    raw.set(pixels.subarray(y * width, (y + 1) * width), rowStart + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const ihdrChunk = makeChunk('IHDR', ihdr);
  const idatChunk = makeChunk('IDAT', compressed);
  const iendChunk = makeChunk('IEND', new Uint8Array(0));

  const totalLen =
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const png = Buffer.allocUnsafe(totalLen);
  let offset = 0;
  png.set(PNG_SIGNATURE, offset);
  offset += PNG_SIGNATURE.length;
  png.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  png.set(idatChunk, offset);
  offset += idatChunk.length;
  png.set(iendChunk, offset);
  return png;
}

export interface QrRenderOptions {
  width?: number;
  margin?: number;
  ecc?: 'L' | 'M' | 'Q' | 'H';
}

export function generateQrSvg(text: string, opts: QrRenderOptions = {}): string {
  return renderSVG(text, {
    ecc: opts.ecc ?? 'M',
    border: opts.margin ?? 2,
    pixelSize: 8,
    blackColor: '#111111',
    whiteColor: '#ffffff',
  });
}

export function generateQrPngBuffer(text: string, opts: QrRenderOptions = {}): Buffer {
  const margin = Math.max(0, Math.min(8, Math.round(opts.margin ?? 2)));
  const encoded = encode(text, {
    ecc: opts.ecc ?? 'M',
    border: margin,
  });
  const modules = encoded.size;
  const targetWidth = Math.max(modules, Math.min(1024, Math.round(opts.width ?? 360)));
  const scale = Math.max(1, Math.floor(targetWidth / modules));
  const imgSize = modules * scale;
  const pixels = new Uint8Array(imgSize * imgSize);
  pixels.fill(255);

  for (let my = 0; my < modules; my++) {
    const row = encoded.data[my];
    if (!row) continue;
    for (let mx = 0; mx < modules; mx++) {
      if (!row[mx]) continue;
      for (let sy = 0; sy < scale; sy++) {
        const yOffset = (my * scale + sy) * imgSize + mx * scale;
        for (let sx = 0; sx < scale; sx++) {
          pixels[yOffset + sx] = 0;
        }
      }
    }
  }

  return encodeGrayscalePng(imgSize, imgSize, pixels);
}
