import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export interface CompatSqliteDb {
  readonly engine: 'node:sqlite' | 'sql.js';
  exec(sql: string): void;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): T | undefined;
  run(sql: string, params?: unknown[]): { changes: number };
  transaction<T>(fn: () => T): T;
  exportBytes(): Uint8Array;
  close(): void;
}

export type PreferredEngine = 'auto' | 'node:sqlite' | 'sql.js';

function normalizeParam(val: unknown): null | number | bigint | string | Uint8Array {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number' || typeof val === 'bigint' || typeof val === 'string') return val;
  if (Buffer.isBuffer(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  if (val instanceof ArrayBuffer) return new Uint8Array(val);
  return JSON.stringify(val);
}

function copyDbWithSidecars(srcDbPath: string, dstDbPath: string): void {
  fs.copyFileSync(srcDbPath, dstDbPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const srcSide = `${srcDbPath}${suffix}`;
    if (fs.existsSync(srcSide)) {
      fs.copyFileSync(srcSide, `${dstDbPath}${suffix}`);
    }
  }
}

function cleanupTempDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
}

async function openNodeSqlite(opts: {
  filePath?: string;
  bytes?: Uint8Array;
}): Promise<CompatSqliteDb> {
  const mod = (await import('node:sqlite')) as {
    DatabaseSync: new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): {
        all(...params: unknown[]): unknown[];
        get(...params: unknown[]): unknown;
        run(...params: unknown[]): { changes: number | bigint };
      };
      close(): void;
    };
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-compat-'));
  const workDbPath = path.join(tmpDir, 'work.db');

  if (opts.filePath) {
    copyDbWithSidecars(opts.filePath, workDbPath);
  } else if (opts.bytes && opts.bytes.byteLength > 0) {
    fs.writeFileSync(workDbPath, opts.bytes, { mode: 0o600 });
  }

  let db = new mod.DatabaseSync(workDbPath);
  // Flush any WAL frames cleanly into work.db when opening copied live VPS DBs
  try {
    if (opts.filePath || (opts.bytes && opts.bytes.byteLength > 0)) {
      const jm = db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
      if (String(jm?.journal_mode ?? '').toLowerCase() === 'wal') {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
      }
    }
  } catch {
    // ignore pragma issues on fresh/empty DBs
  }

  let closed = false;
  return {
    engine: 'node:sqlite',
    exec(sql: string) {
      db.exec(sql);
    },
    all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
      const normalized = params.map(normalizeParam);
      return db.prepare(sql).all(...normalized) as T[];
    },
    get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | undefined {
      const normalized = params.map(normalizeParam);
      return db.prepare(sql).get(...normalized) as T | undefined;
    },
    run(sql: string, params: unknown[] = []): { changes: number } {
      const normalized = params.map(normalizeParam);
      const res = db.prepare(sql).run(...normalized);
      return { changes: Number(res.changes ?? 0) };
    },
    transaction<T>(fn: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    exportBytes(): Uint8Array {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
      } catch {
        // ignore
      }
      const outPath = path.join(tmpDir, `export-${crypto.randomBytes(4).toString('hex')}.db`);
      db.close();
      try {
        fs.copyFileSync(workDbPath, outPath);
        const buf = fs.readFileSync(outPath);
        return new Uint8Array(buf);
      } finally {
        try {
          fs.unlinkSync(outPath);
        } catch {
          // ignore
        }
        if (!closed) {
          db = new mod.DatabaseSync(workDbPath);
        }
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } finally {
        cleanupTempDir(tmpDir);
      }
    },
  };
}

let sqlJsPromise: Promise<import('sql.js').SqlJsStatic> | null = null;

async function getSqlJs(): Promise<import('sql.js').SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      const mod = await import('sql.js');
      const init = mod.default;
      const req = createRequire(import.meta.url);
      const wasmPath = req.resolve('sql.js/dist/sql-wasm.wasm');
      return init({ locateFile: () => wasmPath });
    })();
  }
  return sqlJsPromise;
}

async function openSqlJsDatabase(bytes?: Uint8Array): Promise<CompatSqliteDb> {
  const SQL = await getSqlJs();
  const db = bytes && bytes.byteLength > 0 ? new SQL.Database(bytes) : new SQL.Database();

  const bindArgs = (params: unknown[]) =>
    params.map((p) => {
      const v = normalizeParam(p);
      return v as import('sql.js').SqlValue;
    });

  return {
    engine: 'sql.js',
    exec(sql: string) {
      db.exec(sql);
    },
    all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
      const stmt = db.prepare(sql);
      try {
        if (params.length > 0) stmt.bind(bindArgs(params));
        const rows: T[] = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as T);
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
    get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | undefined {
      const stmt = db.prepare(sql);
      try {
        if (params.length > 0) stmt.bind(bindArgs(params));
        if (!stmt.step()) return undefined;
        return stmt.getAsObject() as T;
      } finally {
        stmt.free();
      }
    },
    run(sql: string, params: unknown[] = []): { changes: number } {
      const stmt = db.prepare(sql);
      try {
        if (params.length > 0) stmt.bind(bindArgs(params));
        stmt.step();
        return { changes: db.getRowsModified() };
      } finally {
        stmt.free();
      }
    },
    transaction<T>(fn: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
    },
    exportBytes(): Uint8Array {
      return db.export();
    },
    close() {
      db.close();
    },
  };
}

export async function openCompatSqlite(opts: {
  filePath?: string;
  bytes?: Uint8Array;
  engine?: PreferredEngine;
} = {}): Promise<CompatSqliteDb> {
  const preferred = opts.engine ?? 'auto';
  if (preferred === 'sql.js') {
    const raw = opts.filePath ? new Uint8Array(fs.readFileSync(opts.filePath)) : opts.bytes;
    return openSqlJsDatabase(raw);
  }

  try {
    return await openNodeSqlite(opts);
  } catch (err) {
    if (preferred === 'node:sqlite') {
      throw err;
    }
    const raw = opts.filePath ? new Uint8Array(fs.readFileSync(opts.filePath)) : opts.bytes;
    return openSqlJsDatabase(raw);
  }
}
