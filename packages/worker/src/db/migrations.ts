import type { SqliteClient } from './durable-sqlite-adapter.js';
import m0000 from '../../drizzle/0000_famous_swordsman.sql';
import m0001 from '../../drizzle/0001_phase2_multi_provider.sql';
import m0002 from '../../drizzle/0002_phase3_receipt_archive.sql';
import m0003 from '../../drizzle/0003_phase4_cards_killswitch_monitor.sql';
import m0004 from '../../drizzle/0004_phase5_logs_tg_admins_username.sql';
import m0005 from '../../drizzle/0005_phase6_referral_per_service_trial.sql';
import m0006 from '../../drizzle/0006_phase7_campaigns_and_promos.sql';
import m0007 from '../../drizzle/0007_phase8_completeness_and_fixes.sql';
import m0008 from '../../drizzle/0008_provisioning_assurance.sql';
import m0009 from '../../drizzle/0009_assurance_constraints_and_fixes.sql';
import m0010 from '../../drizzle/0010_phase9_panels_promos_analytics.sql';
import m0011 from '../../drizzle/0011_renewal_idempotency_checkpoint.sql';
import m0012 from '../../drizzle/0012_trial_quotas_and_provider_rules.sql';
import m0013 from '../../drizzle/0013_pre_purchase_messages.sql';
import m0014 from '../../drizzle/0014_cloudflare_storage.sql';
import m0015 from '../../drizzle/0015_instant_delivery_trust_clawback.sql';
import m0016 from '../../drizzle/0016_panel_service_pricing.sql';

export interface MigrationEntry {
  tag: string;
  when: number;
  sql: string;
}

export const MIGRATIONS: readonly MigrationEntry[] = [
  { tag: '0000_famous_swordsman', when: 1795878910891, sql: m0000 },
  { tag: '0001_phase2_multi_provider', when: 1795947200000, sql: m0001 },
  { tag: '0002_phase3_receipt_archive', when: 1795965600000, sql: m0002 },
  { tag: '0003_phase4_cards_killswitch_monitor', when: 1795980000000, sql: m0003 },
  { tag: '0004_phase5_logs_tg_admins_username', when: 1796030000000, sql: m0004 },
  { tag: '0005_phase6_referral_per_service_trial', when: 1796045000000, sql: m0005 },
  { tag: '0006_phase7_campaigns_and_promos', when: 1796060000000, sql: m0006 },
  { tag: '0007_phase8_completeness_and_fixes', when: 1796080000000, sql: m0007 },
  { tag: '0008_provisioning_assurance', when: 1796120000000, sql: m0008 },
  { tag: '0009_assurance_constraints_and_fixes', when: 1796130000000, sql: m0009 },
  { tag: '0010_phase9_panels_promos_analytics', when: 1796200000000, sql: m0010 },
  { tag: '0011_renewal_idempotency_checkpoint', when: 1796510000000, sql: m0011 },
  { tag: '0012_trial_quotas_and_provider_rules', when: 1796600000000, sql: m0012 },
  { tag: '0013_pre_purchase_messages', when: 1796650000000, sql: m0013 },
  { tag: '0014_cloudflare_storage', when: 1796700000000, sql: m0014 },
  { tag: '0015_instant_delivery_trust_clawback', when: 1797408870440, sql: m0015 },
  { tag: '0016_panel_service_pricing', when: 1797450000000, sql: m0016 },
];

/**
 * Applies pending SubFlow SQLite migrations inside Durable Object storage atomically.
 * Compatible with upstream `__drizzle_migrations` tracking so restored VPS databases
 * seamlessly advance to the Cloudflare storage tables (0014+).
 */
export function runMigrations(sqlite: SqliteClient): { applied: string[] } {
  const applied: string[] = [];
  sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hash text NOT NULL,
        created_at numeric
      )
    `);

    const lastRow = sqlite
      .prepare('SELECT id, hash, created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1')
      .get<{ id: number; hash: string; created_at: number | string }>();

    const lastCreatedAt = lastRow ? Number(lastRow.created_at ?? 0) : -1;
    const insertStmt = sqlite.prepare(
      'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)'
    );

    for (const entry of MIGRATIONS) {
      if (entry.when <= lastCreatedAt) {
        continue;
      }
      const chunks = entry.sql
        .split('--> statement-breakpoint')
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.length > 0);

      for (const stmt of chunks) {
        sqlite.exec(stmt);
      }
      insertStmt.run(entry.tag, entry.when);
      applied.push(entry.tag);
    }
  });
  return { applied };
}
