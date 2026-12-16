import { Hono, type Context } from 'hono';
import type { SqliteClient } from '../../db/durable-sqlite-adapter.js';
import type { ProviderRegistry } from '../../providers/registry.js';
import type { ChannelService } from '../../services/channel.service.js';
import type { SettingsService } from '../../services/settings.service.js';

function isForwardedRequest(c: Context): boolean {
  return (
    c.req.header('cf-connecting-ip') !== undefined ||
    c.req.header('x-forwarded-for') !== undefined ||
    c.req.header('x-real-ip') !== undefined
  );
}

export function createHealthRoutes(opts: {
  sqlite: SqliteClient;
  registry: ProviderRegistry;
  settingsService?: SettingsService;
  channelService?: ChannelService;
  allowExternalHealthProbe?: boolean;
}): Hono {
  const router = new Hono();

  router.get('/health', async (c) => {
    if (!opts.allowExternalHealthProbe && isForwardedRequest(c)) {
      return c.body(null, 404);
    }

    const journalMode = String(opts.sqlite.pragma('journal_mode', { simple: true }) ?? 'durable-sqlite');
    const live = c.req.query('live') === '1';
    let providers: ReturnType<typeof opts.registry.getCachedHealthReport>;
    if (live) {
      providers = await opts.registry.healthCheckAll();
    } else {
      providers = opts.registry.getCachedHealthReport();
      opts.registry.refreshHealthCacheIfStale();
    }
    const providersOk = Object.values(providers).every((p) => p.ok);
    const allSettings = opts.settingsService?.getAll();
    const dbOk = ['wal', 'durable-sqlite', 'delete', 'memory'].includes(journalMode.toLowerCase());

    return c.json(
      {
        ok: dbOk && providersOk,
        healthMode: live ? 'live' : 'cached',
        db: { ok: dbOk, journalMode, databaseSizeBytes: opts.sqlite.storage.sql.databaseSize },
        runtime: 'cloudflare-workers',
        providers,
        channels: allSettings
          ? {
              archive: {
                enabled: allSettings.receipt_archive_channel.enabled,
                configured: Boolean(allSettings.receipt_archive_channel.chatId),
                verified: allSettings.receipt_archive_channel.verified,
              },
              alerts: {
                enabled: allSettings.admin_alerts_channel.enabled,
                configured: Boolean(allSettings.admin_alerts_channel.chatId),
                verified: allSettings.admin_alerts_channel.verified,
              },
            }
          : undefined,
      },
      200,
    );
  });

  router.get('/alert-target', (c) => {
    if (!opts.allowExternalHealthProbe && isForwardedRequest(c)) {
      return c.body(null, 404);
    }
    const targets = opts.channelService?.getAlertTargets() ?? {
      primaryChatId: null,
      allChatIds: [],
    };
    return c.json(targets, 200);
  });

  return router;
}
