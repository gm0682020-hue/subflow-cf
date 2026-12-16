import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompatSqliteDb } from './sqlite-driver.js';

export interface DrizzleJournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface LoadedMigration {
  tag: string;
  when: number;
  sql: string;
  hash: string;
}

export function resolveDrizzleMigrationsDir(explicitDir?: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicitDir,
    path.resolve(here, '../../worker/drizzle'),
    path.resolve(here, '../../../worker/drizzle'),
    path.resolve(process.cwd(), 'packages/worker/drizzle'),
    path.resolve(process.cwd(), 'packages/server/drizzle'),
  ].filter((d): d is string => Boolean(d));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'meta', '_journal.json'))) {
      return dir;
    }
  }
  throw new Error(
    `Could not locate SubFlow Drizzle migrations folder (checked: ${candidates.join(', ')})`,
  );
}

export function loadMigrationsUpTo(opts: {
  maxPrefix?: string;
  migrationsDir?: string;
  excludeTags?: readonly string[];
} = {}): LoadedMigration[] {
  const dir = resolveDrizzleMigrationsDir(opts.migrationsDir);
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    entries: DrizzleJournalEntry[];
  };
  const excluded = new Set(opts.excludeTags ?? []);

  const maxIdx =
    opts.maxPrefix !== undefined
      ? Number(opts.maxPrefix.replace(/\D+/g, ''))
      : Number.POSITIVE_INFINITY;

  const out: LoadedMigration[] = [];
  for (const entry of journal.entries) {
    if (excluded.has(entry.tag)) continue;
    const entryNum = Number(entry.tag.split('_')[0] ?? entry.idx);
    if (entryNum > maxIdx) continue;
    const sqlPath = path.join(dir, `${entry.tag}.sql`);
    if (!fs.existsSync(sqlPath)) {
      throw new Error(`Missing Drizzle SQL file: ${sqlPath}`);
    }
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const hash = crypto.createHash('sha256').update(sql).digest('hex');
    out.push({
      tag: entry.tag,
      when: entry.when,
      sql,
      hash,
    });
  }
  return out;
}

/**
 * Applies pending SubFlow SQLite migrations using exact Drizzle journal timestamps
 * and SHA-256 hashes so upstream VPS drizzle-orm/better-sqlite3/migrator accepts
 * generated .db files without attempting re-execution.
 */
export function applyMigrationsUpTo(
  db: CompatSqliteDb,
  opts: {
    maxPrefix?: string;
    migrationsDir?: string;
    recordDrizzleShaHash?: boolean;
    excludeTags?: readonly string[];
  } = {},
): { applied: string[]; totalAfter: number } {
  const migrations = loadMigrationsUpTo(opts);
  const useShaHash = opts.recordDrizzleShaHash !== false;
  const applied: string[] = [];

  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hash text NOT NULL,
        created_at numeric
      )
    `);

    const lastRow = db.get<{ id: number; hash: string; created_at: number | string }>(
      'SELECT id, hash, created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1',
    );
    const lastWhen = lastRow ? Number(lastRow.created_at ?? 0) : -1;

    for (const entry of migrations) {
      if (entry.when <= lastWhen) continue;
      const chunks = entry.sql
        .split('--> statement-breakpoint')
        .map((c) => c.trim())
        .filter((c) => c.length > 0);

      for (const stmt of chunks) {
        db.exec(stmt);
      }

      db.run(
        'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
        [useShaHash ? entry.hash : entry.tag, entry.when],
      );
      applied.push(entry.tag);
    }
  });

  const row = db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"');
  return { applied, totalAfter: Number(row?.cnt ?? migrations.length) };
}
