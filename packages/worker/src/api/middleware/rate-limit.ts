import type { Context, MiddlewareHandler } from 'hono';

interface Bucket {
  timestamps: number[];
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
  }
  return true;
}

function isValidIpv6(ip: string): boolean {
  if (!ip.includes(':') || ip.length > 45) return false;
  return /^[0-9a-fA-F:]+(%[a-zA-Z0-9_.-]+)?$/.test(ip);
}

export function sanitizeIpCandidate(raw: string | undefined): string | null {
  if (!raw) return null;
  let trimmed = raw.trim().replace(/^\[|\]$/g, '');
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (isValidIpv4(v4)) {
      trimmed = v4;
    }
  }
  if (isValidIpv4(trimmed) || isValidIpv6(trimmed)) {
    return trimmed;
  }
  return null;
}

export function extractClientIp(c: Context, trustProxyHeaders = true): string {
  const socketIp = sanitizeIpCandidate(
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
      ?.remoteAddress,
  );
  if (trustProxyHeaders) {
    const cfIp = sanitizeIpCandidate(c.req.header('cf-connecting-ip'));
    if (cfIp) return cfIp;
    const realIp = sanitizeIpCandidate(c.req.header('x-real-ip'));
    if (realIp) return realIp;
    const xff = sanitizeIpCandidate(c.req.header('x-forwarded-for')?.split(',')[0]);
    if (xff) return xff;
    return socketIp ?? 'unknown';
  }
  return socketIp ?? 'unknown';
}

export class SlidingWindowCounter {
  private readonly buckets = new Map<string, Bucket>();
  private lastPruneAt = 0;

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
    private readonly maxKeys = 10_000,
  ) {}

  private pruneBucket(bucket: Bucket, now: number): void {
    const cutoff = now - this.windowMs;
    if (bucket.timestamps.length > 0 && bucket.timestamps[0]! <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    }
  }

  private evictStale(now: number, force = false): void {
    const pruneInterval = Math.min(this.windowMs, 30_000);
    if (!force && (this.buckets.size <= 2000 || now - this.lastPruneAt < pruneInterval)) {
      return;
    }
    this.lastPruneAt = now;
    const cutoff = now - this.windowMs;
    for (const [k, b] of this.buckets.entries()) {
      if (b.timestamps.every((ts) => ts <= cutoff)) {
        this.buckets.delete(k);
      }
    }
    const maxCap = force ? Math.max(0, this.maxKeys - 1) : this.maxKeys;
    while (this.buckets.size > maxCap) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }

  isLimited(key: string, now = Date.now()): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket) return false;
    this.pruneBucket(bucket, now);
    return bucket.timestamps.length >= this.maxRequests;
  }

  hit(key: string, now = Date.now()): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) {
        this.evictStale(now, true);
      }
      bucket = { timestamps: [] };
      this.buckets.set(key, bucket);
    } else {
      // Refresh insertion order for bounded LRU-style eviction
      this.buckets.delete(key);
      this.buckets.set(key, bucket);
    }
    this.pruneBucket(bucket, now);
    if (bucket.timestamps.length >= this.maxRequests) {
      this.evictStale(now, false);
      return false;
    }
    bucket.timestamps.push(now);
    this.evictStale(now, false);
    return true;
  }
}

export function createSlidingRateLimiter(opts: {
  windowMs: number;
  maxRequests: number;
  keyFn?: (c: Parameters<MiddlewareHandler>[0]) => string;
}): MiddlewareHandler {
  const counter = new SlidingWindowCounter(opts.windowMs, opts.maxRequests);

  return async (c, next) => {
    const key = opts.keyFn ? opts.keyFn(c) : extractClientIp(c);
    if (!counter.hit(key)) {
      return c.json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }, 429);
    }
    await next();
  };
}
