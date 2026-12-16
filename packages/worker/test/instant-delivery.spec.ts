import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { subscriptions, users, walletTransactions } from '../src/db/schema.js';
import type { SubFlowCoreDO } from '../src/worker.js';
import { buildWiredTestServices, createSamplePngBytes } from './helpers.js';

describe('Cloudflare DO Instant Delivery, Duplicate Detection & Non-Negative Clawback', () => {
  it('provisions order immediately upon receipt, detects duplicate receipt hashes, and auto-revokes on rejection', async () => {
    const id = env.SUBFLOW_CORE.idFromName('instant-delivery-order-do');
    const stub = env.SUBFLOW_CORE.get(id);

    await runInDurableObject(stub, async (instance: SubFlowCoreDO) => {
      const { db, sqlite } = instance;
      const svc = buildWiredTestServices(sqlite, db);
      svc.userService.upsertTelegramUser({ id: 71001, username: 'inst_buyer', firstName: 'Instant' });
      const prod = svc.catalogService.createProduct({
        name: 'CF Instant Plan',
        providerKey: 'solidlayer',
        pricingMode: 'fixed_variants',
        allowInstantDelivery: true,
        sortOrder: 1,
        isActive: true,
      }, 1);
      const variant = svc.catalogService.createVariant({
        productId: prod.id,
        name: '20GB 30D',
        trafficGb: 20,
        durationDays: 30,
        priceToman: 120_000,
        costPriceToman: 50_000,
        solidlayerParams: {},
        sortOrder: 1,
        isActive: true,
      }, 1);

      const png1 = createSamplePngBytes('receipt-instant-1');
      const { order, receipt } = svc.receiptService.submitOrderReceipt({
        userId: 71001,
        orderType: 'purchase',
        variantId: variant.id,
        imageBuffer: png1,
        referenceCode: 'REF-CF-101',
        idempotencyKey: 'cf-inst-ord-1',
      });

      const instRes = await svc.instantDeliveryService.tryProvisionOrderImmediately({
        orderId: order.id,
        receiptId: receipt.id,
        notifyUser: true,
      });
      expect(instRes.provisioned).toBe(true);
      expect(instRes.subscription).toBeTruthy();

      // Second order reusing exact same PNG fails duplicate instant eligibility
      const png2Submission = svc.receiptService.submitOrderReceipt({
        userId: 71001,
        orderType: 'purchase',
        variantId: variant.id,
        imageBuffer: png1,
        referenceCode: 'REF-CF-102',
        idempotencyKey: 'cf-inst-ord-2',
      });
      const dupInfo = svc.receiptService.findDuplicateIndicators(png2Submission.receipt);
      expect(dupInfo.hasDuplicate).toBe(true);
      expect(dupInfo.duplicateImageReceiptIds).toContain(receipt.id);
      const dupInst = await svc.instantDeliveryService.tryProvisionOrderImmediately({
        orderId: png2Submission.order.id,
        receiptId: png2Submission.receipt.id,
        notifyUser: false,
      });
      expect(dupInst.provisioned).toBe(false);
      expect(dupInst.reasonCode).toBe('duplicate_receipt_detected');

      // Admin rejects first receipt -> review + auto_revoke disables upstream sub & blocks user
      const review = svc.receiptService.reviewReceipt({
        receiptId: receipt.id,
        decision: 'rejected',
        adminUserId: 1,
        via: 'web',
        rejectionReason: 'Fake slip test',
        enforcementMode: 'auto_revoke',
        restrictUserInstant: true,
      });
      expect(review.outcome).toBe('rejected');

      const enforced = await svc.instantDeliveryService.enforceRejectedReceipt({
        receiptId: receipt.id,
        adminUserId: 1,
        mode: 'auto_revoke',
        restrictUserInstant: true,
        rejectionReason: 'Fake slip test',
      });
      expect(enforced.enforcementStatus).toBe('auto_revoked');
      expect(enforced.disabledSubscriptionIds).toContain(instRes.subscription!.id);
      expect(svc.mockAdapter.disableCalls).toContain(instRes.subscription!.upstreamId);

      const dbSub = db.select().from(subscriptions).where(eq(subscriptions.id, instRes.subscription!.id)).get();
      expect(dbSub?.cachedStatus).toBe('disabled');
      const dbUser = db.select().from(users).where(eq(users.id, 71001)).get();
      expect(dbUser?.instantDeliveryBlocked).toBe(1);
    });
  });

  it('caps provisional wallet topup clawback to available balance without ever going negative', async () => {
    const id = env.SUBFLOW_CORE.idFromName('instant-delivery-clawback-do');
    const stub = env.SUBFLOW_CORE.get(id);

    await runInDurableObject(stub, async (instance: SubFlowCoreDO) => {
      const { db, sqlite } = instance;
      const svc = buildWiredTestServices(sqlite, db);
      svc.settingsService.updateMany({ instant_delivery_wallet_topup_enabled: true }, 1);
      svc.userService.upsertTelegramUser({ id: 71002, username: 'claw_user', firstName: 'Claw' });

      const rcpt = svc.receiptService.submitTopupReceipt({
        userId: 71002,
        amountToman: 100_000,
        referenceCode: 'CLAW-CF-1',
      });
      const credit = svc.instantDeliveryService.tryProvisionTopupImmediately(rcpt.id);
      expect(credit.credited).toBe(true);
      expect(svc.walletService.getBalance(71002)).toBe(100_000);

      // Spend 60,000 before admin catches the fake slip (leaving 40,000)
      svc.walletService.adminAdjustBalance({
        userId: 71002,
        deltaToman: -60_000,
        reason: 'Partial spend before review',
        adminUserId: 1,
        idempotencyKey: 'claw-spend-60k',
      });
      expect(svc.walletService.getBalance(71002)).toBe(40_000);

      svc.receiptService.reviewReceipt({
        receiptId: rcpt.id,
        decision: 'rejected',
        adminUserId: 1,
        via: 'web',
        enforcementMode: 'auto_revoke',
      });
      const enf = await svc.instantDeliveryService.enforceRejectedReceipt({
        receiptId: rcpt.id,
        adminUserId: 1,
        mode: 'auto_revoke',
      });

      expect(enf.clawedBackWalletToman).toBe(40_000);
      expect(svc.walletService.getBalance(71002)).toBe(0);
      const txs = db
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.userId, 71002))
        .all();
      expect(txs.some((t) => t.type === 'fraud_clawback' && t.amountToman === -40_000)).toBe(true);
    });
  });
});
