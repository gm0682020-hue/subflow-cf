import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ProviderUnavailableError, UsernameTakenError } from '../src/core/domain/errors.js';
import { campaigns, orders, users } from '../src/db/schema.js';
import { SubFlowCoreDO } from '../src/worker.js';
import { buildWiredTestServices } from './helpers.js';

describe('Assurance recovery, Trials, Cooperative DO Campaigns & Receipts Archive', () => {
  it('auto-recovers transient failures via AssuranceService and refunds permanent UsernameTaken failures', async () => {
    const id = env.SUBFLOW_CORE.idFromName('assurance-flow');
    const stub = env.SUBFLOW_CORE.get(id);

    const out = await runInDurableObject(stub, async (inst: SubFlowCoreDO) => {
      const svc = buildWiredTestServices(inst.sqlite, inst.db);
      const user = svc.userService.upsertTelegramUser({ id: 40001, username: 'assure_u' });
      svc.walletService.adminAdjustBalance({
        userId: user.id,
        adminUserId: 1,
        deltaToman: 200_000,
        reason: 'seed',
        idempotencyKey: 'seed-bal-40001',
      });

      const prod = svc.catalogService.createProduct({
        name: 'پرو محصول',
        providerKey: 'solidlayer',
        pricingMode: 'fixed_variants',
        minDays: 1,
        maxDays: 90,
        daysStep: 1,
        minGb: 1,
        maxGb: 500,
        gbStep: 1,
        isActive: true,
        sortOrder: 1,
      }, 1);
      const variant = svc.catalogService.createVariant({
        productId: prod.id,
        name: 'پایه ۳۰ روزه',
        durationDays: 30,
        trafficGb: 30,
        priceToman: 80_000,
        isActive: true,
        sortOrder: 1,
      }, 1);

      // 1. Transient failure -> recovers automatically on AssuranceService.runCycle()
      svc.mockAdapter.failNextWith = new ProviderUnavailableError('solidlayer', 'temporary upstream 503');
      const ord1 = svc.orderService.createWalletOrder({
        userId: user.id,
        orderType: 'purchase',
        variantId: variant.id,
        desiredUsername: 'transient_ok',
        idempotencyKey: 'assure-transient-1',
      });
      const failRes1 = await svc.provisioningService.executeOrder(ord1.id);
      expect(failRes1.outcome).toBe('failed');

      // Simulate retry backoff window elapsed so AssuranceService picks up transient failure
      inst.db.update(orders).set({ nextRetryAt: Date.now() - 1000 }).where(eq(orders.id, ord1.id)).run();
      await svc.assuranceService.runCycle({ ignoreCooldownMs: true });
      const recoveredOrd1 = inst.db.select().from(orders).where(eq(orders.id, ord1.id)).get();

      // 2. Permanent UsernameTaken failure -> refunds wallet safely once
      svc.mockAdapter.failNextWith = new UsernameTakenError('Username already exists');
      const ord2 = svc.orderService.createWalletOrder({
        userId: user.id,
        orderType: 'purchase',
        variantId: variant.id,
        desiredUsername: 'taken_name',
        idempotencyKey: 'assure-perm-2',
      });
      await svc.provisioningService.executeOrder(ord2.id);
      await svc.assuranceService.runCycle({ ignoreCooldownMs: true });

      const refundedOrd2 = inst.db.select().from(orders).where(eq(orders.id, ord2.id)).get();
      const finalBal = svc.walletService.getBalance(user.id);

      return {
        ord1Status: recoveredOrd1?.status,
        ord2Status: refundedOrd2?.status,
        finalBal,
      };
    });

    expect(out.ord1Status).toBe('completed');
    expect(out.ord2Status).toBe('refunded');
    expect(out.finalBal).toBe(120_000); // 200k - 80k (ord1) - 80k (ord2) + 80k refund = 120k
  });

  it('enforces per-provider free trial limits and processes cooperative DO Alarm campaign batches', async () => {
    const id = env.SUBFLOW_CORE.idFromName('trials-campaigns');
    const stub = env.SUBFLOW_CORE.get(id);

    const out = await runInDurableObject(stub, async (inst: SubFlowCoreDO) => {
      const svc = buildWiredTestServices(inst.sqlite, inst.db);
      const u1 = svc.userService.upsertTelegramUser({ id: 50001, username: 'trial_one' });
      const u2 = svc.userService.upsertTelegramUser({ id: 50002, username: 'trial_two' });
      const u3 = svc.userService.upsertTelegramUser({ id: 50003, username: 'trial_three' });

      svc.catalogService.createProduct({
        name: 'سرویس تستی',
        providerKey: 'solidlayer',
        pricingMode: 'custom_builder',
        minDays: 1,
        maxDays: 90,
        daysStep: 1,
        minGb: 1,
        maxGb: 100,
        gbStep: 1,
        customPricePerDayToman: 500,
        customPricePerGbToman: 2000,
        isActive: true,
        sortOrder: 1,
      }, 1);

      const t1 = await svc.trialService.claimFreeTrial(u1.id, 'solidlayer');
      const t2 = await svc.trialService.claimFreeTrial(u1.id, 'solidlayer');
      expect(t1.outcome).toBe('completed');
      expect(t2.outcome).toBe('already_claimed');

      svc.trialService.resetEligibility(u1.id, 1);
      const t3 = await svc.trialService.claimFreeTrial(u1.id, 'solidlayer');
      expect(t3.outcome).toBe('completed');

      // Cooperative campaign batching: 3 users, maxMessages=2 per tick -> completes in 2 ticks
      let scheduledCalls = 0;
      svc.campaignService.setScheduleAlarmCallback(() => {
        scheduledCalls++;
      });

      const camp = svc.campaignService.launchCampaign({
        title: 'آگهی تست کلادفلر',
        messageText: 'سلام به همه کاربران SubFlow',
        audience: 'all',
        ctaType: 'shop',
        ctaLabel: 'ورود به فروشگاه',
        adminUserId: 1,
      });

      const tick1 = await svc.campaignService.processAlarmBatch(2);
      const tick2 = await svc.campaignService.processAlarmBatch(2);
      const campAfter = inst.db.select().from(campaigns).where(eq(campaigns.id, camp.id)).get();
      const nonBlockedUsers = inst.db.select().from(users).all().length;

      return {
        scheduledCalls,
        tick1More: tick1.hasMore,
        tick2More: tick2.hasMore,
        sentCount: campAfter?.sentCount,
        campStatus: campAfter?.status,
        nonBlockedUsers,
        sentMsgsRecorded: svc.sentMessages.length,
        userIdsCount: [u1.id, u2.id, u3.id].length,
      };
    });

    expect(out.scheduledCalls).toBe(1);
    expect(out.sentCount).toBe(3);
    expect(out.campStatus).toBe('completed');
    expect(out.tick2More).toBe(false);
    expect(out.sentMsgsRecorded).toBeGreaterThanOrEqual(3);
  });
});
