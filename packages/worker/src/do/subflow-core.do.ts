import { DurableObject } from 'cloudflare:workers';
import type { Bot } from 'grammy';
import type { Hono } from 'hono';
import { createHttpApp } from '../api/app.js';
import type { RequestIdEnv } from '../api/middleware/request-id.js';
import { bindBotHandlers, createTelegramBot } from '../bot/bot.js';
import type { AppServices } from '../bot/types.js';
import {
  extractRawEnvRecord,
  parseAdminIdsList,
  PERSISTED_ENV_STORAGE_KEY,
  SETUP_STATE_STORAGE_KEY,
  tryLoadEnv,
  type AppEnv,
} from '../config/env.js';
import { logger, setSystemLogSink } from '../core/logging/logger.js';
import { randomHexToken } from '../core/security/crypto.js';
import {
  createDurableDatabase,
  createDurableSqliteClient,
  fullSchema,
  type AppDatabase,
  type SqliteClient,
} from '../db/durable-sqlite-adapter.js';
import { runMigrations } from '../db/migrations.js';
import { seedDatabase } from '../db/seed.js';
import { ReceiptStorage } from '../platform/receipt-storage.js';
import type { SafeProviderUrlOptions } from '../providers/http-helpers.js';
import { ProviderRegistry } from '../providers/registry.js';
import { AppDeliveryService } from '../services/app-delivery.service.js';
import { AssuranceService } from '../services/assurance.service.js';
import { AuditService } from '../services/audit.service.js';
import { AuthService } from '../services/auth.service.js';
import { BackupRestoreService } from '../services/backup-restore.service.js';
import { CampaignService } from '../services/campaign.service.js';
import { CardPoolService } from '../services/card-pool.service.js';
import { CatalogService } from '../services/catalog.service.js';
import { ChannelService } from '../services/channel.service.js';
import { CompatService } from '../services/compat.service.js';
import { CopyService } from '../services/copy.service.js';
import { GuideService } from '../services/guide.service.js';
import { InstantDeliveryService } from '../services/instant-delivery.service.js';
import { MetricsService } from '../services/metrics.service.js';
import { MonitoringService } from '../services/monitoring.service.js';
import { NotifierService } from '../services/notifier.service.js';
import { OrderService } from '../services/order.service.js';
import { PanelManagerService } from '../services/panel.service.js';
import { PricingService } from '../services/pricing.service.js';
import { PromoService } from '../services/promo.service.js';
import { ProvisioningService } from '../services/provisioning.service.js';
import { ReceiptArchiveService } from '../services/receipt-archive.service.js';
import { ReceiptService } from '../services/receipt.service.js';
import { SettingsService } from '../services/settings.service.js';
import { SubscriptionService } from '../services/subscription.service.js';
import { SystemLogService } from '../services/system-log.service.js';
import { SystemUpdateService } from '../services/system-update.service.js';
import { TelegramAdminService } from '../services/telegram-admin.service.js';
import { TrialService } from '../services/trial.service.js';
import {
  UserMessageService,
  installTelegramOutgoingLogger,
} from '../services/user-message.service.js';
import { UserService } from '../services/user.service.js';
import { WalletService } from '../services/wallet.service.js';
import { createSetupHttpApp, type PersistedSetupState } from '../setup/setup.routes.js';

const BOOTSTRAP_TOKEN_STORAGE_KEY = 'subflow:setup_bootstrap_token:v1';
const LAST_ASSURANCE_AT_KEY = 'subflow:last_assurance_at:v1';
const LAST_REMINDER_AT_KEY = 'subflow:last_reminder_at:v1';
const LAST_BACKUP_AT_KEY = 'subflow:last_auto_backup_at:v1';

interface LiveRuntime {
  envCfg: AppEnv;
  bot: Bot;
  services: AppServices;
  httpApp: Hono<RequestIdEnv>;
  assuranceService: AssuranceService;
  campaignService: CampaignService;
  subscriptionService: SubscriptionService;
  authService: AuthService;
  backupRestoreService: BackupRestoreService;
  monitoringService: MonitoringService;
}

function getBlockedSelfPorts(envCfg: AppEnv): number[] {
  const ports = new Set<number>([envCfg.PORT]);
  if (envCfg.PORT > 0) ports.add(envCfg.PORT);
  return Array.from(ports).filter((p) => p > 0);
}

function resolveMiniappUrl(envCfg: AppEnv): string {
  if (envCfg.PUBLIC_URL?.trim()) {
    return envCfg.PUBLIC_URL.trim().replace(/\/+$/, '');
  }
  if (envCfg.MINIAPP_DOMAIN && envCfg.MINIAPP_DOMAIN !== 'localhost') {
    return `https://${envCfg.MINIAPP_DOMAIN}`;
  }
  return 'https://localhost';
}

export class SubFlowCoreDO extends DurableObject<Env> {
  public readonly sqlite: SqliteClient;
  public readonly db: AppDatabase;

  private runtime: LiveRuntime | null = null;
  private setupApp: Hono<RequestIdEnv> | null = null;
  private nextAlarmDeadlineMs = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sqlite = createDurableSqliteClient(ctx.storage);
    this.db = createDurableDatabase(this.sqlite, { schema: fullSchema });

    ctx.blockConcurrencyWhile(async () => {
      try {
        this.sqlite.pragma('foreign_keys = ON');
      } catch {
        // Ignore if runtime authorizer prevents pragma override
      }
      runMigrations(this.sqlite);
      await this.bootFromStorage();
    });
  }

  private async bootFromStorage(requestOrigin?: string): Promise<void> {
    const persistedOverrides =
      (await this.ctx.storage.get<Record<string, string>>(PERSISTED_ENV_STORAGE_KEY)) ?? null;
    const rawEnv = extractRawEnvRecord(this.env, persistedOverrides, requestOrigin);
    const parsed = tryLoadEnv(rawEnv);

    if (parsed.ok) {
      this.setupApp = null;
      this.initializeLiveRuntime(parsed.env);
      const existingAlarm = await this.ctx.storage.getAlarm();
      if (!existingAlarm) {
        await this.ensureAlarmWithin(60_000);
      }
      return;
    }

    if (rawEnv.ALLOW_SETUP !== 'false') {
      await this.initializeSetupRuntime(rawEnv);
    }
  }

  private async initializeSetupRuntime(rawEnv: Record<string, string | undefined>): Promise<void> {
    const persistedState =
      (await this.ctx.storage.get<PersistedSetupState>(SETUP_STATE_STORAGE_KEY)) ?? null;
    if (persistedState?.locked) {
      this.setupApp = null;
      return;
    }

    let bootstrapToken = (rawEnv.SETUP_BOOTSTRAP_TOKEN ?? '').trim();
    if (bootstrapToken.length < 32) {
      const storedToken = await this.ctx.storage.get<string>(BOOTSTRAP_TOKEN_STORAGE_KEY);
      if (storedToken && storedToken.length >= 32) {
        bootstrapToken = storedToken;
      } else {
        bootstrapToken = randomHexToken(24);
        await this.ctx.storage.put(BOOTSTRAP_TOKEN_STORAGE_KEY, bootstrapToken);
      }
    }

    const isProd = (rawEnv.NODE_ENV ?? 'production') === 'production';
    const allowLoopback = ['1', 'true', 'yes', 'on'].includes(
      String(rawEnv.ALLOW_LOOPBACK_PANELS ?? '').toLowerCase(),
    );

    const { app } = createSetupHttpApp({
      bootstrapToken,
      sqlite: this.sqlite,
      db: this.db,
      storage: this.ctx.storage,
      rawEnv,
      initialLocked: Boolean(persistedState?.locked),
      panelDomain: rawEnv.PANEL_DOMAIN,
      publicUrl: rawEnv.PUBLIC_URL,
      isProduction: isProd,
      trustProxyHeaders: true,
      allowLoopbackPanels: allowLoopback,
      blockedPorts: [],
      onSetupCompleted: async (validatedEnv) => {
        this.setupApp = null;
        await this.ctx.storage.delete(BOOTSTRAP_TOKEN_STORAGE_KEY);
        this.initializeLiveRuntime(validatedEnv);
        await this.ensureAlarmWithin(5_000);
        this.ctx.waitUntil(this.tryRegisterTelegramWebhook(validatedEnv));
      },
    });
    this.setupApp = app;
  }

  private initializeLiveRuntime(envCfg: AppEnv): void {
    // Bridge non-secret display/formatting keys to process.env for helper utilities
    if (typeof process !== 'undefined' && process.env) {
      process.env.APP_NAME = envCfg.APP_NAME;
      process.env.USERNAME_PREFIX = envCfg.USERNAME_PREFIX;
      process.env.TIMEZONE = envCfg.TIMEZONE;
    }

    const systemLogService = new SystemLogService(this.sqlite, this.db);
    setSystemLogSink((entry) => {
      systemLogService.writeEntry(entry);
    });

    seedDatabase(this.db, {
      bootstrapAdminUsername: envCfg.BOOTSTRAP_ADMIN_USERNAME || undefined,
      bootstrapAdminPassword: envCfg.BOOTSTRAP_ADMIN_PASSWORD || undefined,
      bootstrapAdminTelegramId: envCfg.BOOTSTRAP_ADMIN_TELEGRAM_ID,
      adminIds: parseAdminIdsList(envCfg.ADMIN_IDS),
      supportContact: envCfg.SUPPORT_CONTACT || undefined,
      appName: envCfg.APP_NAME,
      appTitle: envCfg.APP_TITLE,
      usernamePrefix: envCfg.USERNAME_PREFIX,
      defaultLocale: envCfg.DEFAULT_LOCALE,
    });

    const r2Bucket = (this.env as unknown as { RECEIPTS_BUCKET?: R2Bucket }).RECEIPTS_BUCKET;
    const receiptStorage = new ReceiptStorage(
      this.db,
      r2Bucket,
      (p) => this.ctx.waitUntil(p),
    );

    const urlPolicy: SafeProviderUrlOptions = {
      allowLoopback: envCfg.ALLOW_LOOPBACK_PANELS,
      blockedPorts: getBlockedSelfPorts(envCfg),
    };

    const settingsService = new SettingsService(this.db, {
      receiptArchiveChannelId: envCfg.RECEIPT_ARCHIVE_CHANNEL_ID,
      adminAlertChannelId: envCfg.ADMIN_ALERT_CHANNEL_ID,
    });
    const registry = new ProviderRegistry();
    const panelManagerService = new PanelManagerService(
      this.db,
      registry,
      settingsService,
      envCfg.APP_ENCRYPTION_KEY,
      urlPolicy,
    );
    panelManagerService.bootstrapFromEnv(envCfg);

    const authService = new AuthService(this.db, {
      botToken: envCfg.TELEGRAM_BOT_TOKEN,
      miniappJwtSecret: envCfg.MINIAPP_JWT_SECRET,
      adminSessionSecret: envCfg.ADMIN_SESSION_SECRET,
      appEncryptionKey: envCfg.APP_ENCRYPTION_KEY,
    });
    const auditService = new AuditService(this.db);
    const copyService = new CopyService(settingsService, {
      appName: envCfg.APP_NAME,
      appTitle: envCfg.APP_TITLE,
      defaultLocale: envCfg.DEFAULT_LOCALE,
    });
    const metricsService = new MetricsService(this.db);
    const cardPoolService = new CardPoolService(this.sqlite, this.db, settingsService);
    const userService = new UserService(this.db);
    const catalogService = new CatalogService(this.db, registry, settingsService);
    panelManagerService.onChanged(() => catalogService.invalidateCache());
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(this.sqlite, this.db, settingsService);
    const walletService = new WalletService(this.sqlite, this.db);
    const receiptService = new ReceiptService(
      this.sqlite,
      this.db,
      walletService,
      pricingService,
      receiptStorage,
      settingsService,
      promoService,
    );
    const orderService = new OrderService(
      this.sqlite,
      this.db,
      walletService,
      pricingService,
      promoService,
    );
    const provisioningService = new ProvisioningService(
      this.sqlite,
      this.db,
      registry,
      catalogService,
      settingsService,
      { usernamePrefix: envCfg.USERNAME_PREFIX },
    );
    const subscriptionService = new SubscriptionService(this.db, registry, settingsService);
    const trialService = new TrialService(
      this.sqlite,
      this.db,
      settingsService,
      provisioningService,
    );
    const appDeliveryService = new AppDeliveryService(settingsService);
    const guideService = new GuideService(settingsService);

    const bot = createTelegramBot(envCfg.TELEGRAM_BOT_TOKEN);
    const userMessageService = new UserMessageService(this.db);
    installTelegramOutgoingLogger(bot, userMessageService);

    const channelService = new ChannelService(bot, settingsService);
    const telegramAdminService = new TelegramAdminService(this.sqlite, this.db);
    const notifierService = new NotifierService(
      bot,
      settingsService,
      userService,
      receiptService,
      subscriptionService,
    );
    notifierService.attachChannelService(channelService);
    notifierService.attachTelegramAdminService(telegramAdminService);
    notifierService.attachDb(this.db);
    notifierService.setUrlPolicy(urlPolicy);

    const instantDeliveryService = new InstantDeliveryService(
      this.sqlite,
      this.db,
      registry,
      settingsService,
      receiptService,
      walletService,
      orderService,
      provisioningService,
      subscriptionService,
      notifierService,
    );

    const receiptArchiveService = new ReceiptArchiveService(
      this.db,
      bot,
      settingsService,
      receiptService,
      notifierService,
    );

    const miniappUrl = resolveMiniappUrl(envCfg);
    const campaignService = new CampaignService(this.db, bot, miniappUrl);
    campaignService.setScheduleAlarmCallback((delayMs) => {
      void this.ensureAlarmWithin(delayMs);
    });

    const assuranceService = new AssuranceService(
      this.db,
      registry,
      settingsService,
      orderService,
      provisioningService,
      notifierService,
    );

    const monitoringService = new MonitoringService(
      this.sqlite,
      this.db,
      registry,
      bot,
      settingsService,
      {
        assetsBound: Boolean(this.env.ASSETS),
        r2Enabled: Boolean(r2Bucket),
      },
    );

    const systemUpdateService = new SystemUpdateService({
      auditService,
      githubRepo: envCfg.UPDATE_GITHUB_REPO,
    });

    const backupRestoreService = new BackupRestoreService(
      this.sqlite,
      this.db,
      this.ctx.storage,
      r2Bucket,
    );
    const compatService = new CompatService(
      this.sqlite,
      this.db,
      this.ctx.storage,
      receiptStorage,
      envCfg.APP_ENCRYPTION_KEY,
      r2Bucket,
    );

    const services: AppServices = {
      sqlite: this.sqlite,
      receiptStorage,
      registry,
      panelManagerService,
      authService,
      auditService,
      backupRestoreService,
      compatService,
      settingsService,
      channelService,
      cardPoolService,
      metricsService,
      monitoringService,
      systemLogService,
      systemUpdateService,
      telegramAdminService,
      promoService,
      campaignService,
      userMessageService,
      userService,
      catalogService,
      pricingService,
      walletService,
      receiptService,
      receiptArchiveService,
      instantDeliveryService,
      orderService,
      provisioningService,
      assuranceService,
      subscriptionService,
      trialService,
      appDeliveryService,
      guideService,
      notifierService,
      miniappUrl,
      telegramWebhookConfig: {
        botToken: envCfg.TELEGRAM_BOT_TOKEN,
        webhookPathSecret: envCfg.WEBHOOK_PATH_SECRET,
        webhookSecret: envCfg.TELEGRAM_WEBHOOK_SECRET,
        miniappDomain: envCfg.MINIAPP_DOMAIN,
        publicUrl: envCfg.PUBLIC_URL,
      },
      bot,
    };

    bindBotHandlers(bot, services);
    campaignService.resumeInterruptedCampaigns();

    const httpApp = createHttpApp({
      services,
      copyService,
      metricsService,
      webhookPathSecret: envCfg.WEBHOOK_PATH_SECRET,
      webhookHeaderSecret: envCfg.TELEGRAM_WEBHOOK_SECRET,
      miniappDomain: envCfg.MINIAPP_DOMAIN,
      panelDomain: envCfg.PANEL_DOMAIN,
      isProduction: envCfg.NODE_ENV === 'production',
      allowExternalHealthProbe: envCfg.ALLOW_EXTERNAL_HEALTH_PROBE,
      trustProxyHeaders: envCfg.TRUST_PROXY,
      serveStaticFrontends: envCfg.SERVE_STATIC_FRONTENDS,
      assetsFetcher: this.env.ASSETS,
    });

    this.runtime = {
      envCfg,
      bot,
      services,
      httpApp,
      assuranceService,
      campaignService,
      subscriptionService,
      authService,
      backupRestoreService,
      monitoringService,
    };
  }

  private async tryRegisterTelegramWebhook(envCfg: AppEnv): Promise<void> {
    const publicBase = envCfg.PUBLIC_URL?.trim().replace(/\/+$/, '');
    if (!publicBase || !publicBase.startsWith('https://')) return;
    if (!this.runtime) return;
    const targetUrl = `${publicBase}/wh/${envCfg.WEBHOOK_PATH_SECRET}`;
    try {
      await this.runtime.bot.api.setWebhook(targetUrl, {
        secret_token: envCfg.TELEGRAM_WEBHOOK_SECRET,
        drop_pending_updates: false,
      });
      logger.info('bot.webhook', 'Telegram webhook synchronized on Cloudflare Worker', {
        targetUrl,
      });
    } catch (err) {
      logger.warn('bot.webhook', 'Telegram webhook registration deferred', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async ensureAlarmWithin(delayMs: number): Promise<void> {
    const target = Date.now() + Math.max(100, delayMs);
    const existing = await this.ctx.storage.getAlarm();
    if (!existing || target < existing) {
      this.nextAlarmDeadlineMs = target;
      await this.ctx.storage.setAlarm(target);
    }
  }

  override async fetch(request: Request): Promise<Response> {
    if (!this.runtime && !this.setupApp) {
      const origin = new URL(request.url).origin;
      await this.bootFromStorage(origin);
    }

    if (this.runtime) {
      return this.runtime.httpApp.fetch(request, this.env);
    }

    if (this.setupApp) {
      return this.setupApp.fetch(request, this.env);
    }

    return Response.json(
      {
        error: {
          code: 'NOT_CONFIGURED',
          message:
            'SubFlow Worker is not configured and web /setup is disabled. Configure secrets via Wrangler and redeploy.',
        },
      },
      { status: 503 },
    );
  }

  override async alarm(): Promise<void> {
    await this.runMaintenanceTick(true);
  }

  async runScheduledCron(_cron: string): Promise<{ ok: boolean; ranAssurance: boolean; ranCampaign: boolean }> {
    return this.runMaintenanceTick(false);
  }

  private async runMaintenanceTick(fromAlarm: boolean): Promise<{
    ok: boolean;
    ranAssurance: boolean;
    ranCampaign: boolean;
  }> {
    if (!this.runtime) {
      return { ok: false, ranAssurance: false, ranCampaign: false };
    }

    const rt = this.runtime;
    const now = Date.now();
    let ranAssurance = false;
    let ranCampaign = false;
    let nextDelay = 60_000;

    // 1. Provisioning & renewal assurance recovery tick (>= every 20s)
    const lastAssurance = (await this.ctx.storage.get<number>(LAST_ASSURANCE_AT_KEY)) ?? 0;
    if (now - lastAssurance >= 19_000 || fromAlarm) {
      await this.ctx.storage.put(LAST_ASSURANCE_AT_KEY, now);
      try {
        await rt.assuranceService.runCycle();
        ranAssurance = true;
      } catch (err) {
        logger.error('assurance', 'DO assurance tick failed', { error: String(err) });
      }
    }

    // 2. Cooperative broadcast campaign batch tick (<= 15 messages per alarm invocation)
    try {
      const campRes = await rt.campaignService.processAlarmBatch(15);
      if (campRes.hasMore) {
        ranCampaign = true;
        nextDelay = Math.min(nextDelay, campRes.nextDelayMs || 1000);
      }
    } catch (err) {
      logger.error('campaign', 'DO campaign batch failed', { error: String(err) });
    }

    // 3. Expiry/traffic reminders & session cleanup (>= every 30 min)
    const lastReminder = (await this.ctx.storage.get<number>(LAST_REMINDER_AT_KEY)) ?? 0;
    if (now - lastReminder >= 30 * 60_000) {
      await this.ctx.storage.put(LAST_REMINDER_AT_KEY, now);
      try {
        await rt.subscriptionService.runExpiryAndTrafficReminders(rt.bot);
        rt.authService.purgeExpiredSessions();
      } catch (err) {
        logger.error('maintenance', 'Periodic reminder/session sweep failed', {
          error: String(err),
        });
      }
    }

    // 4. Scheduled automatic JSON-GZ snapshot backup (>= every 24 hours)
    const lastBackup = (await this.ctx.storage.get<number>(LAST_BACKUP_AT_KEY)) ?? 0;
    if (now - lastBackup >= 24 * 60 * 60_000) {
      await this.ctx.storage.put(LAST_BACKUP_AT_KEY, now);
      try {
        await rt.backupRestoreService.createBackupArchive('scheduled');
      } catch (err) {
        logger.error('backup', 'Scheduled DO snapshot backup failed', { error: String(err) });
      }
    }

    await this.ensureAlarmWithin(nextDelay);
    return { ok: true, ranAssurance, ranCampaign };
  }
}
