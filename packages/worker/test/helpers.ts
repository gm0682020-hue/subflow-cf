import crypto from 'node:crypto';
import type { Bot } from 'grammy';
import type { AppDatabase, SqliteClient } from '../src/db/durable-sqlite-adapter.js';
import { seedDatabase } from '../src/db/seed.js';
import { generateQrPngBuffer } from '../src/platform/qr.js';
import { ReceiptStorage } from '../src/platform/receipt-storage.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type {
  ProviderAdapterType,
  ProviderCapabilities,
  ProviderCreateInput,
  ProviderHealthResult,
  ProviderLiveStatus,
  ProviderRenewInput,
  ProviderRenewResult,
  ProviderSubscriptionResult,
  VpnProviderAdapter,
} from '../src/providers/types.js';
import { AssuranceService } from '../src/services/assurance.service.js';
import { AuditService } from '../src/services/audit.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { CampaignService } from '../src/services/campaign.service.js';
import { CardPoolService } from '../src/services/card-pool.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { ChannelService } from '../src/services/channel.service.js';
import { InstantDeliveryService } from '../src/services/instant-delivery.service.js';
import { NotifierService } from '../src/services/notifier.service.js';
import { OrderService } from '../src/services/order.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { PromoService } from '../src/services/promo.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { ReceiptArchiveService } from '../src/services/receipt-archive.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import { SettingsService } from '../src/services/settings.service.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { TrialService } from '../src/services/trial.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';

export const TEST_BOT_TOKEN = '123456789:AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPPQQ';
export const TEST_SECRET_32 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

export function buildSignedTelegramInitData(
  botToken: string,
  user: { id: number; username?: string; first_name?: string },
  authDateSec = Math.floor(Date.now() / 1000),
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDateSec));
  params.set('query_id', 'AAHdF6IQAAAAAN0XohDhrOrc');
  params.set('user', JSON.stringify(user));

  const pairs: string[] = [];
  for (const [k, v] of params.entries()) {
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

export function createSamplePngBytes(label = 'test-receipt'): Buffer {
  return generateQrPngBuffer(label, { width: 84, margin: 1 });
}

export class MockVpnAdapter implements VpnProviderAdapter {
  public readonly capabilities: ProviderCapabilities;
  public createCalls = 0;
  public renewCalls = 0;
  public disableCalls: string[] = [];
  public enableCalls: string[] = [];
  public failNextWith: Error | null = null;
  public nextStatus: ProviderLiveStatus = {
    upstreamId: 'up-1001',
    status: 'active',
    usedBytes: 1024 ** 3,
    totalBytes: 50 * 1024 ** 3,
    expiresAtMs: Date.now() + 30 * 86_400_000,
    subscriptionUrl: 'https://sub.example.com/up-1001',
  };
  private seq = 1000;

  constructor(providerKey = 'solidlayer', supportsInPlaceRenewal = true) {
    this.capabilities = {
      providerKey,
      adapterType: providerKey as ProviderAdapterType,
      displayName: `Panel-${providerKey}`,
      customPackageStrategy: 'native_arbitrary',
      renewalStrategy: supportsInPlaceRenewal ? 'native_in_place' : 'replacement_with_warning',
      preservesSubscriptionUrlOnRenew: supportsInPlaceRenewal,
      supportsResetLink: true,
      supportsExternalReferenceLookup: false,
      fallbackNotes: '',
    };
  }

  async healthCheck(): Promise<ProviderHealthResult> {
    return {
      ok: !this.failNextWith,
      latencyMs: 5,
      detail: this.failNextWith ? this.failNextWith.message : 'ok',
    };
  }

  async createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult> {
    this.createCalls++;
    if (this.failNextWith) {
      const err = this.failNextWith;
      this.failNextWith = null;
      throw err;
    }
    const id = `up-${++this.seq}-${input.username}`;
    return {
      upstreamId: id,
      username: input.username,
      subscriptionUrl: `https://sub.example.com/${id}`,
      enabled: true,
      usedBytes: 0,
      totalBytes: input.trafficGb * 1024 ** 3,
      expiresAtMs: Date.now() + input.durationSeconds * 1000,
      status: 'active',
    };
  }

  async getSubscriptionStatus(_upstreamId: string): Promise<ProviderLiveStatus> {
    return this.nextStatus;
  }

  async renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult> {
    this.renewCalls++;
    if (this.failNextWith) {
      const err = this.failNextWith;
      this.failNextWith = null;
      throw err;
    }
    const inPlace = this.capabilities.preservesSubscriptionUrlOnRenew;
    const nextId = inPlace ? input.upstreamId : `up-${++this.seq}-ren`;
    return {
      subscription: {
        upstreamId: nextId,
        username: `user_${nextId}`,
        subscriptionUrl: `https://sub.example.com/${nextId}`,
        enabled: true,
        usedBytes: 0,
        totalBytes: input.trafficGb * 1024 ** 3,
        expiresAtMs: Date.now() + input.durationDays * 86_400_000,
        status: 'active',
      },
      replacedSubscriptionUrl: !inPlace,
    };
  }

  async revokeSubscriptionLink(upstreamId: string): Promise<ProviderSubscriptionResult> {
    return {
      upstreamId,
      username: `user_${upstreamId}`,
      subscriptionUrl: `https://sub.example.com/reset/${upstreamId}`,
      enabled: true,
      usedBytes: 0,
      totalBytes: 50 * 1024 ** 3,
      expiresAtMs: Date.now() + 30 * 86_400_000,
      status: 'active',
    };
  }

  async enableSubscription(upstreamId: string): Promise<void> {
    this.enableCalls.push(upstreamId);
    this.nextStatus = { ...this.nextStatus, upstreamId, status: 'active' };
  }

  async disableSubscription(upstreamId: string): Promise<void> {
    this.disableCalls.push(upstreamId);
    this.nextStatus = { ...this.nextStatus, upstreamId, status: 'disabled' };
  }
}

export function createMockBotRecorder() {
  const sentMessages: Array<{ chatId: string | number; text: string; method: string }> = [];
  let nextMsgId = 10;

  const mockBot = {
    botInfo: { id: 999999, is_bot: true, first_name: 'SubFlowTestBot', username: 'subflow_test_bot' },
    api: {
      sendMessage: async (chatId: string | number, text: string) => {
        const message_id = ++nextMsgId;
        sentMessages.push({ chatId, text, method: 'sendMessage' });
        return { message_id, chat: { id: chatId } };
      },
      sendPhoto: async (chatId: string | number, _photo: unknown, opts?: { caption?: string }) => {
        const message_id = ++nextMsgId;
        sentMessages.push({ chatId, text: opts?.caption ?? '[photo]', method: 'sendPhoto' });
        return { message_id, chat: { id: chatId } };
      },
      sendDocument: async (chatId: string | number, _doc: unknown, opts?: { caption?: string }) => {
        const message_id = ++nextMsgId;
        sentMessages.push({ chatId, text: opts?.caption ?? '[doc]', method: 'sendDocument' });
        return { message_id, chat: { id: chatId } };
      },
      editMessageCaption: async () => true,
      editMessageText: async () => true,
      getMe: async () => ({ id: 999999, is_bot: true, first_name: 'SubFlowTestBot', username: 'subflow_test_bot' }),
      getWebhookInfo: async () => ({ url: 'https://example.com/wh/test', pending_update_count: 0 }),
      getChatMember: async () => ({ status: 'administrator', can_post_messages: true }),
    },
  } as unknown as Bot;

  return { bot: mockBot, sentMessages };
}

export function buildWiredTestServices(sqlite: SqliteClient, db: AppDatabase) {
  seedDatabase(db, {
    bootstrapAdminUsername: 'admin',
    bootstrapAdminPassword: 'AdminStrongPassword123!',
    bootstrapAdminTelegramId: 9001,
    adminIds: [9001],
    appName: 'SubFlowTest',
    usernamePrefix: 'sft',
    defaultLocale: 'fa-IR',
  });

  const receiptStorage = new ReceiptStorage(db);
  const settingsService = new SettingsService(db);
  const registry = new ProviderRegistry();
  const mockAdapter = new MockVpnAdapter('solidlayer', true);
  registry.register(mockAdapter);

  const authService = new AuthService(db, {
    botToken: TEST_BOT_TOKEN,
    miniappJwtSecret: TEST_SECRET_32,
    adminSessionSecret: TEST_SECRET_32,
    appEncryptionKey: TEST_SECRET_32,
  });
  const auditService = new AuditService(db);
  const cardPoolService = new CardPoolService(sqlite, db, settingsService);
  const userService = new UserService(db);
  const catalogService = new CatalogService(db, registry, settingsService);
  const pricingService = new PricingService(catalogService, registry, settingsService);
  const promoService = new PromoService(sqlite, db, settingsService);
  const walletService = new WalletService(sqlite, db);
  const receiptService = new ReceiptService(
    sqlite,
    db,
    walletService,
    pricingService,
    receiptStorage,
    settingsService,
    promoService,
  );
  const orderService = new OrderService(sqlite, db, walletService, pricingService, promoService);
  const provisioningService = new ProvisioningService(
    sqlite,
    db,
    registry,
    catalogService,
    settingsService,
    { usernamePrefix: 'sft' },
  );
  const subscriptionService = new SubscriptionService(db, registry, settingsService);
  const trialService = new TrialService(sqlite, db, settingsService, provisioningService);

  const { bot, sentMessages } = createMockBotRecorder();
  const channelService = new ChannelService(bot, settingsService);
  const notifierService = new NotifierService(
    bot,
    settingsService,
    userService,
    receiptService,
    subscriptionService,
  );
  notifierService.attachChannelService(channelService);
  notifierService.attachDb(db);

  const receiptArchiveService = new ReceiptArchiveService(
    db,
    bot,
    settingsService,
    receiptService,
    notifierService,
  );
  const campaignService = new CampaignService(db, bot, 'https://mini.example.com');
  const assuranceService = new AssuranceService(
    db,
    registry,
    settingsService,
    orderService,
    provisioningService,
    notifierService,
  );
  const instantDeliveryService = new InstantDeliveryService(
    sqlite,
    db,
    registry,
    settingsService,
    receiptService,
    walletService,
    orderService,
    provisioningService,
    subscriptionService,
    notifierService,
  );

  return {
    sqlite,
    db,
    receiptStorage,
    settingsService,
    registry,
    mockAdapter,
    authService,
    auditService,
    cardPoolService,
    userService,
    catalogService,
    pricingService,
    promoService,
    walletService,
    receiptService,
    orderService,
    provisioningService,
    subscriptionService,
    trialService,
    bot,
    sentMessages,
    channelService,
    notifierService,
    receiptArchiveService,
    instantDeliveryService,
    campaignService,
    assuranceService,
  };
}
