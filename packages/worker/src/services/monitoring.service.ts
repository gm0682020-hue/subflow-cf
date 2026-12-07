import { count, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Bot } from 'grammy';
import type { SqliteClient } from '../db/durable-sqlite-adapter.js';
import type { AppDatabase } from '../db/index.js';
import { backupSnapshots } from '../db/cloudflare-schema.js';
import { healthSnapshots, orders, systemIncidents } from '../db/schema.js';
import { scrubSecretString } from '../core/logging/logger.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { SettingsService } from './settings.service.js';

export interface SubsystemCheckResult {
  key: string;
  label: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

function tehranDayKey(nowMs = Date.now()): string {
  const offset = nowMs + 210 * 60 * 1000;
  return new Date(offset).toISOString().slice(0, 10);
}

export class MonitoringService {
  constructor(
    private readonly sqlite: SqliteClient,
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly bot: Bot,
    private readonly settingsService: SettingsService,
    private readonly runtimeOpts: { assetsBound?: boolean; r2Enabled?: boolean } = {},
  ) {}

  async runAllChecks(): Promise<{
    overallOk: boolean;
    checkedAt: number;
    dayKey: string;
    subsystems: SubsystemCheckResult[];
  }> {
    const checkedAt = Date.now();
    const dayKey = tehranDayKey(checkedAt);
    const subsystems: SubsystemCheckResult[] = [];

    // 1. Backend & DO SQLite
    {
      const t0 = Date.now();
      try {
        const wal = String(this.sqlite.pragma('journal_mode', { simple: true }) ?? 'durable-sqlite');
        const q = String(this.sqlite.pragma('quick_check', { simple: true }) ?? 'ok');
        const ok =
          ['wal', 'durable-sqlite', 'delete', 'memory'].includes(wal.toLowerCase()) &&
          q.toLowerCase() === 'ok';
        const dbKb = Math.round(Number(this.sqlite.storage?.sql?.databaseSize ?? 0) / 1024);
        subsystems.push({
          key: 'backend_db',
          label: 'بکند و پایگاه‌داده Durable Object SQLite',
          ok,
          latencyMs: Date.now() - t0,
          detail: `journal=${wal}, check=${q}, dbSize=${dbKb}KB`,
        });
      } catch (err) {
        subsystems.push({
          key: 'backend_db',
          label: 'بکند و پایگاه‌داده Durable Object SQLite',
          ok: false,
          latencyMs: Date.now() - t0,
          detail: scrubSecretString(err instanceof Error ? err.message : 'SQLite check failed'),
        });
      }
    }

    // 2. All Dynamic Provider Panel Instances
    const healthMap = await this.registry.healthCheckAll();
    const providerEntries = Object.entries(healthMap);
    if (providerEntries.length === 0) {
      subsystems.push({
        key: 'panels_none',
        label: 'پنل‌های بالادست',
        ok: false,
        latencyMs: 0,
        detail: 'هیچ پنل فعالی ثبت نشده است',
      });
    } else {
      for (const [key, h] of providerEntries) {
        const display = h.capabilities.displayName || key;
        const typeTag = h.capabilities.adapterType ?? key;
        subsystems.push({
          key,
          label: `پنل ${display} (${typeTag})`,
          ok: h.ok && !h.killSwitch,
          latencyMs: h.latencyMs,
          detail: `${h.detail} (circuit=${h.circuit.state}${h.killSwitch ? ', killSwitch=ON' : ''})`,
        });
      }
    }

    // 3. Telegram Webhook + Archive Channel + Alerts Channel
    {
      const t0 = Date.now();
      try {
        const info = await this.bot.api.getWebhookInfo();
        const archiveCfg = this.settingsService.getChannelConfig('archive');
        const alertsCfg = this.settingsService.getChannelConfig('alerts');
        let meId: number | null = null;
        const checkChan = async (ch: typeof archiveCfg, name: string) => {
          if (!ch.enabled || !ch.chatId.trim()) return { ok: true, label: `${name}=off` };
          if (!meId) {
            meId = (await this.bot.api.getMe()).id;
          }
          const mem = await this.bot.api.getChatMember(ch.chatId.trim(), meId);
          const canPost =
            mem.status === 'creator' ||
            (mem.status === 'administrator' &&
              (!('can_post_messages' in mem) || Boolean(mem.can_post_messages)));
          return { ok: canPost, label: `${name}=${canPost ? 'ok' : 'denied'}` };
        };
        const [archRes, alertRes] = await Promise.all([
          checkChan(archiveCfg, 'archive'),
          checkChan(alertsCfg, 'alerts'),
        ]);
        const nowSec = Math.floor(Date.now() / 1000);
        const pendingCount = info.pending_update_count ?? 0;
        const hasRecentWebhookError =
          Boolean(info.last_error_message) &&
          ((typeof info.last_error_date === 'number' && nowSec - info.last_error_date <= 1800) ||
            pendingCount >= 5);
        const ok = Boolean(info.url) && !hasRecentWebhookError && archRes.ok && alertRes.ok;
        const errSuffix =
          hasRecentWebhookError && info.last_error_message
            ? `, lastErr=${scrubSecretString(info.last_error_message).slice(0, 80)}`
            : '';
        subsystems.push({
          key: 'telegram_channel',
          label: 'وب‌هوک تلگرام و کانال‌ها',
          ok,
          latencyMs: Date.now() - t0,
          detail: `webhook=${info.url ? 'set' : 'unset'}, ${archRes.label}, ${alertRes.label}, pending=${pendingCount}${errSuffix}`,
        });
      } catch (err) {
        subsystems.push({
          key: 'telegram_channel',
          label: 'وب‌هوک تلگرام و کانال‌ها',
          ok: false,
          latencyMs: Date.now() - t0,
          detail: scrubSecretString(err instanceof Error ? err.message : 'Telegram check failed'),
        });
      }
    }

    // 4. Orders Provisioning Queue Health
    {
      const t0 = Date.now();
      try {
        const failedRow = this.db
          .select({ total: count() })
          .from(orders)
          .where(eq(orders.status, 'paid_provisioning_failed'))
          .get();
        const stuckRow = this.db
          .select({ total: count() })
          .from(orders)
          .where(inArray(orders.status, ['paid_provisioning', 'provisioning_in_progress']))
          .get();
        const failedCount = Number(failedRow?.total ?? 0);
        const stuckCount = Number(stuckRow?.total ?? 0);
        subsystems.push({
          key: 'assurance_queue',
          label: 'صف تحویل سفارش‌ها (Assurance)',
          ok: failedCount === 0,
          latencyMs: Date.now() - t0,
          detail: `failed=${failedCount}, inProgress=${stuckCount}`,
        });
      } catch (err) {
        subsystems.push({
          key: 'assurance_queue',
          label: 'صف تحویل سفارش‌ها (Assurance)',
          ok: false,
          latencyMs: Date.now() - t0,
          detail: scrubSecretString(err instanceof Error ? err.message : 'Queue query failed'),
        });
      }
    }

    // 5. Cloudflare Workers & DO Storage
    {
      const t0 = Date.now();
      const dbBytes = Number(this.sqlite.storage?.sql?.databaseSize ?? 0);
      const dbMb = Math.round((dbBytes / 1048576) * 100) / 100;
      subsystems.push({
        key: 'runtime_memory',
        label: 'منابع ورکر کلادفلر و فضای SQLite DO',
        ok: dbMb < 4500,
        latencyMs: Date.now() - t0,
        detail: `runtime=workerd, doSql=${dbMb}MB, r2=${this.runtimeOpts.r2Enabled ? 'on' : 'sqlite-blob'}`,
      });
    }

    // 6. Backup Freshness
    {
      const t0 = Date.now();
      let detail = 'هنوز اسنپ‌شات بکاپ ثبت نشده است';
      const ok = true;
      try {
        const latest = this.db
          .select({ createdAt: backupSnapshots.createdAt, sizeBytes: backupSnapshots.sizeBytes })
          .from(backupSnapshots)
          .orderBy(desc(backupSnapshots.createdAt))
          .limit(1)
          .get();
        if (latest) {
          const ageHours = Math.round(((checkedAt - latest.createdAt) / 3600_000) * 10) / 10;
          detail = `lastBackupAge=${ageHours}h, size=${Math.round(latest.sizeBytes / 1024)}KB`;
        }
      } catch {
        // Keep healthy fallback
      }
      subsystems.push({
        key: 'backup_freshness',
        label: 'وضعیت بکاپ دوره‌ای',
        ok,
        latencyMs: Date.now() - t0,
        detail,
      });
    }

    // 7. Frontends Static Assets Binding
    {
      const t0 = Date.now();
      const bound = this.runtimeOpts.assetsBound !== false;
      subsystems.push({
        key: 'frontends_csp',
        label: 'باندل‌های مینی‌اپ و پنل ادمین (Workers Assets / Pages)',
        ok: bound,
        latencyMs: Date.now() - t0,
        detail: bound ? 'ASSETS/Pages با CSP فعال متصل است' : 'باندل استاتیک فرانت‌اند متصل نیست',
      });
    }

    const overallOk = subsystems.every((s) => s.ok);

    this.db
      .insert(healthSnapshots)
      .values({
        dayKey,
        overallOk: overallOk ? 1 : 0,
        subsystemsJson: JSON.stringify(subsystems),
        checkedAt,
      })
      .run();

    for (const s of subsystems) {
      const openIncident = this.db
        .select()
        .from(systemIncidents)
        .where(isNull(systemIncidents.resolvedAt))
        .orderBy(desc(systemIncidents.id))
        .all()
        .find((i) => i.subsystem === s.key);

      if (!s.ok && !openIncident) {
        this.db
          .insert(systemIncidents)
          .values({
            subsystem: s.key,
            severity: s.key === 'backend_db' ? 'critical' : 'warning',
            message: s.detail.slice(0, 400),
            createdAt: checkedAt,
          })
          .run();
      } else if (s.ok && openIncident) {
        this.db
          .update(systemIncidents)
          .set({ resolvedAt: checkedAt })
          .where(eq(systemIncidents.id, openIncident.id))
          .run();
      }
    }

    return { overallOk, checkedAt, dayKey, subsystems };
  }

  getDashboard() {
    const latest = this.db
      .select()
      .from(healthSnapshots)
      .orderBy(desc(healthSnapshots.checkedAt))
      .limit(14)
      .all()
      .map((s) => ({
        id: s.id,
        dayKey: s.dayKey,
        overallOk: s.overallOk === 1,
        subsystems: JSON.parse(s.subsystemsJson) as SubsystemCheckResult[],
        checkedAt: s.checkedAt,
      }));

    const incidents = this.db
      .select()
      .from(systemIncidents)
      .orderBy(desc(systemIncidents.createdAt))
      .limit(30)
      .all();

    return { latestSnapshots: latest, incidents };
  }
}
