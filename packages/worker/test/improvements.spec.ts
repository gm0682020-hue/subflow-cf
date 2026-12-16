import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { createHealthRoutes } from '../src/api/routes/health.routes.js';
import { createMiniAppRoutes } from '../src/api/routes/miniapp.routes.js';
import {
  freeTrials,
  orders,
  products,
  productVariants,
  subscriptions,
  telegramAdmins,
  users,
} from '../src/db/schema.js';
import type { ProviderCapabilities, VpnProviderAdapter } from '../src/providers/types.js';
import { CopyService } from '../src/services/copy.service.js';
import { MetricsService } from '../src/services/metrics.service.js';
import {
  compareSemver,
  normalizeSemver,
  WORKER_APP_VERSION,
} from '../src/services/system-update.service.js';
import { SubFlowCoreDO } from '../src/worker.js';
import {
  buildSignedTelegramInitData,
  buildWiredTestServices,
  TEST_BOT_TOKEN,
} from './helpers.js';

describe('Cloudflare edition improvements & semver parity', () => {
  it('parses and compares -cf.<N> semver editions accurately', () => {
    expect(WORKER_APP_VERSION).toBe('1.2.1-cf.1');
    expect(normalizeSemver('v1.2.1-cf.1')).toEqual([1, 2, 1, 1]);
    expect(compareSemver('1.2.1-cf.1', '1.1.1-cf.2')).toBe(1);
    expect(compareSemver('1.1.1-cf.2', '1.1.1-cf.1')).toBe(1);
    expect(compareSemver('1.1.1-cf.10', '1.1.1-cf.2')).toBe(1);
    expect(compareSemver('1.1.1-cf.2', '1.1.1')).toBe(1);
    expect(compareSemver('1.2.0-cf.1', '1.1.9-cf.9')).toBe(1);
  });

  it('serves cached non-blocking /health, syncs expired subs, filters admin wallets, segments trial_no_purchase, and exposes sanitized /history', async () => {
    const id = env.SUBFLOW_CORE.idFromName('improvements-do');
    const stub = env.SUBFLOW_CORE.get(id);

    await runInDurableObject(stub, async (instance: SubFlowCoreDO) => {
      const { db, sqlite } = instance;
      const now = Date.now();
      const svc = buildWiredTestServices(sqlite, db);
      const metricsService = new MetricsService(db);
      const copyService = new CopyService(svc.settingsService);

      let liveProbes = 0;
      const slowCapabilities: ProviderCapabilities = {
        providerKey: 'slow_cf_panel',
        adapterType: 'solidlayer',
        displayName: 'Slow CF Panel',
        customPackageStrategy: 'native_arbitrary',
        renewalStrategy: 'composite_in_place',
        preservesSubscriptionUrlOnRenew: true,
        supportsExternalReferenceLookup: true,
        fallbackNotes: '',
      };
      const slowAdapter: VpnProviderAdapter = {
        capabilities: slowCapabilities,
        healthCheck: async () => {
          liveProbes += 1;
          await new Promise((r) => setTimeout(r, 80));
          return { ok: true, latencyMs: 80, detail: 'ok' };
        },
        createSubscription: async (input) => ({
          upstreamId: input.externalRef,
          username: input.username,
          subscriptionUrl: `https://sub.example.com/${input.externalRef}`,
          enabled: true,
          usedBytes: 0,
          totalBytes: input.trafficGb * 1024 ** 3,
          expiresAtMs: now + input.durationSeconds * 1000,
          status: 'active',
        }),
        renewSubscription: async (input) => ({
          subscription: {
            upstreamId: input.upstreamId,
            username: input.upstreamId,
            subscriptionUrl: `https://sub.example.com/${input.upstreamId}`,
            enabled: true,
            usedBytes: 0,
            totalBytes: input.trafficGb * 1024 ** 3,
            expiresAtMs: now + input.durationDays * 86_400_000,
            status: 'active',
          },
          replacedSubscriptionUrl: false,
        }),
        getSubscriptionStatus: async (upstreamId) => ({
          upstreamId,
          status: 'active',
          usedBytes: 0,
          totalBytes: 10 * 1024 ** 3,
          expiresAtMs: now + 86_400_000,
          subscriptionUrl: `https://sub.example.com/${upstreamId}`,
        }),
      };
      svc.registry.register(slowAdapter);

      const healthApp = new Hono();
      healthApp.route(
        '/internal',
        createHealthRoutes({
          sqlite,
          registry: svc.registry,
          settingsService: svc.settingsService,
        }),
      );

      const cachedRes = await healthApp.request('/internal/health');
      expect(cachedRes.status).toBe(200);
      const cachedBody = (await cachedRes.json()) as { ok: boolean; healthMode: string };
      expect(cachedBody.ok).toBe(true);
      expect(cachedBody.healthMode).toBe('cached');

      const liveRes = await healthApp.request('/internal/health?live=1');
      expect(liveRes.status).toBe(200);
      const liveBody = (await liveRes.json()) as { ok: boolean; healthMode: string };
      expect(liveBody.healthMode).toBe('live');
      expect(liveProbes).toBeGreaterThanOrEqual(1);

      svc.userService.upsertTelegramUser({ id: 4001, username: 'cf_admin', firstName: 'Admin' });
      svc.userService.upsertTelegramUser({ id: 4002, username: 'cf_paid', firstName: 'Paid' });
      svc.userService.upsertTelegramUser({ id: 4003, username: 'cf_trial', firstName: 'Trial' });
      db.update(users).set({ walletBalance: 50_000 }).where(eq(users.id, 4001)).run();
      db.update(users).set({ walletBalance: 15_000 }).where(eq(users.id, 4002)).run();

      db.insert(telegramAdmins)
        .values({
          telegramUserId: 4001,
          username: 'cf_admin',
          role: 'super_admin',
          isActive: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const prod = db
        .insert(products)
        .values({
          name: 'CF Pro',
          providerKey: 'solidlayer',
          pricingMode: 'fixed_variants',
          isActive: 1,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      db.insert(productVariants)
        .values({
          productId: prod.id,
          name: 'Zero Cost CF',
          trafficGb: 30,
          durationDays: 30,
          priceToman: 80_000,
          costPriceToman: 0,
          solidlayerParamsJson: '{}',
          isActive: 1,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      db.insert(subscriptions)
        .values([
          {
            userId: 4002,
            productId: prod.id,
            providerKey: 'solidlayer',
            isTrial: 0,
            upstreamId: 'cf_active',
            subscriptionUrl: 'https://sub.example.com/cf_active',
            label: 'Active',
            cachedStatus: 'active',
            cachedExpiresAt: now + 5 * 86_400_000,
            createdAt: now,
            updatedAt: now,
          },
          {
            userId: 4003,
            productId: prod.id,
            providerKey: 'solidlayer',
            isTrial: 1,
            upstreamId: 'cf_trial_exp',
            subscriptionUrl: 'https://sub.example.com/cf_trial_exp',
            label: 'Trial Expired',
            cachedStatus: 'active',
            cachedExpiresAt: now - 3600_000,
            createdAt: now - 86_400_000,
            updatedAt: now - 3600_000,
          },
        ])
        .run();

      db.insert(freeTrials)
        .values({
          userId: 4003,
          providerKey: 'solidlayer',
          volumeGb: 1,
          durationHours: 24,
          claimedAt: now - 86_400_000,
        })
        .run();

      db.insert(orders)
        .values({
          userId: 4002,
          orderType: 'purchase',
          paymentMethod: 'wallet',
          providerKey: 'solidlayer',
          productId: prod.id,
          amountToman: 80_000,
          status: 'completed',
          idempotencyKey: 'cf-ord-4002',
          createdAt: now - 5000,
          updatedAt: now - 5000,
          completedAt: now - 5000,
        })
        .run();

      const marked = svc.subscriptionService.markLocallyExpiredSubscriptions(now);
      expect(marked).toBe(1);

      const ov = metricsService.getOverviewMetrics({ excludeAdmins: true });
      expect(ov.activeSubscriptions).toBe(1);

      const comp = metricsService.getComprehensiveAnalytics({ window: '30d', excludeAdmins: true });
      expect(comp.userAnalytics.totalWalletLiabilityToman).toBe(15_000);
      expect(comp.userAnalytics.adminWalletLiabilityToman).toBe(50_000);
      expect(comp.financialAnalytics.zeroCostVariantsCount).toBeGreaterThanOrEqual(1);

      const seg = svc.userService.searchUsersAdvanced({ filter: 'trial_no_purchase' });
      expect(seg.users.map((u) => u.id)).toContain(4003);
      expect(svc.campaignService.countTargets('trial_no_purchase')).toBeGreaterThanOrEqual(1);
      expect(svc.campaignService.countTargets('has_wallet_balance')).toBeGreaterThanOrEqual(2);

      // Sanitized /api/miniapp/history check
      const miniApp = new Hono();
      miniApp.route(
        '/api/miniapp',
        createMiniAppRoutes({
          ...svc,
          copyService,
          miniappUrl: 'https://mini.example.com',
          appDeliveryService: {} as never,
          guideService: {} as never,
        }),
      );

      const authRes = await miniApp.request('/api/miniapp/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedTelegramInitData(TEST_BOT_TOKEN, {
            id: 4002,
            username: 'cf_paid',
          }),
        }),
      });
      expect(authRes.status).toBe(200);
      const { token } = (await authRes.json()) as { token: string };

      const histRes = await miniApp.request('/api/miniapp/history', {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(histRes.status).toBe(200);
      const histBody = (await histRes.json()) as { orders: Array<Record<string, unknown>> };
      expect(histBody.orders.length).toBe(1);
      expect('providerKey' in histBody.orders[0]!).toBe(false);
    });
  });
});
