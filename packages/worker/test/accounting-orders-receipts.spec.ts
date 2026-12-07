import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { orders, receipts, subscriptions } from '../src/db/schema.js';
import { SubFlowCoreDO } from '../src/worker.js';
import { buildWiredTestServices, createSamplePngBytes } from './helpers.js';

describe('Accounting, Wallet Ledger, Card Pool, Promos, Receipts & Provisioning', () => {
  it('handles full card-pool assignment, PNG receipt upload, admin approval, referral bonus, promo & provisioning', async () => {
    const id = env.SUBFLOW_CORE.idFromName('accounting-full-flow');
    const stub = env.SUBFLOW_CORE.get(id);

    const out = await runInDurableObject(stub, async (inst: SubFlowCoreDO) => {
      const svc = buildWiredTestServices(inst.sqlite, inst.db);

      // 1. Register referrer & buyer + attribute referral
      const referrer = svc.userService.upsertTelegramUser({ id: 30001, username: 'ref_user', firstName: 'حسین' });
      const buyer = svc.userService.upsertTelegramUser({ id: 30002, username: 'buyer_user', firstName: 'مریم' });
      const refCode = svc.userService.getReferralStats(referrer.id).referralCode;
      const attrRes = svc.userService.attributeReferral(buyer.id, refCode);
      expect(attrRes.attributed).toBe(true);

      // 2. Configure card pool with two active cards + daily cap rotation
      const card1 = svc.cardPoolService.createCard(
        { label: 'کارت اول', cardNumber: '6037991122334455', cardHolder: 'علی محمدی', dailyCapToman: 500_000, isActive: true, sortOrder: 1 },
        1,
      );
      const card2 = svc.cardPoolService.createCard(
        { label: 'کارت دوم', cardNumber: '6104337788990011', cardHolder: 'رضا کریمی', dailyCapToman: 500_000, isActive: true, sortOrder: 2 },
        1,
      );
      const assigned = svc.cardPoolService.selectCardForTicket();
      expect(assigned?.cardNumber).toBe(card1.cardNumber);

      // 3. Create catalog product + variant & promo code
      const prod = svc.catalogService.createProduct({
        name: 'سرویس اختصاصی',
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
        name: '۳۰ روزه ۵۰ گیگ',
        durationDays: 30,
        trafficGb: 50,
        priceToman: 120_000,
        isActive: true,
        sortOrder: 1,
      }, 1);

      svc.promoService.createPromoCode(
        {
          code: 'WELCOME20',
          discountType: 'percent',
          discountValue: 20,
          maxDiscountToman: 30_000,
          minOrderToman: 50_000,
          maxTotalUses: 10,
          maxUsesPerUser: 1,
          appliesToProductId: null,
          startsAt: null,
          expiresAt: null,
          appliesToFlow: 'all',
          firstOrderOnly: false,
          restrictedUserId: null,
          restrictedUserIds: [],
          requiredReferrerUserId: null,
          note: null,
          isActive: true,
        },
        1,
      );

      // 4. Reject invalid receipt magic bytes
      let magicBlocked = false;
      try {
        svc.receiptService.submitTopupReceipt({
          userId: buyer.id,
          amountToman: 200_000,
          imageBuffer: Buffer.from('not-a-real-image-file-header'),
        });
      } catch {
        magicBlocked = true;
      }

      // 5. Submit real PNG topup receipt (250k) -> verify DO BLOB stored -> approve -> credit wallet + 20% referrer commission
      const pngBytes = createSamplePngBytes('receipt-30002');
      const receipt = svc.receiptService.submitTopupReceipt({
        userId: buyer.id,
        amountToman: 250_000,
        referenceCode: 'TRX-88991',
        imageBuffer: pngBytes,
        cardId: card2.id,
        cardNumberSnapshot: card2.cardNumber,
        cardHolderSnapshot: card2.cardHolder,
      });

      const storedBytes = await svc.receiptService.getReceiptImageBytes(receipt.id);
      const reviewRes = svc.receiptService.reviewReceipt({
        receiptId: receipt.id,
        decision: 'approved',
        adminUserId: 1,
        via: 'web',
      });

      // 6. Create wallet order with WELCOME20 promo (20% of 120,000 = 24,000 off => 96,000 Toman!)
      const order = svc.orderService.createWalletOrder({
        userId: buyer.id,
        orderType: 'purchase',
        variantId: variant.id,
        promoCode: 'WELCOME20',
        desiredUsername: 'sara_vpn',
        idempotencyKey: 'order-idem-1',
      });

      // Idempotent retry returns same order without double-charging
      const orderIdemRetry = svc.orderService.createWalletOrder({
        userId: buyer.id,
        orderType: 'purchase',
        variantId: variant.id,
        promoCode: 'WELCOME20',
        desiredUsername: 'sara_vpn',
        idempotencyKey: 'order-idem-1',
      });

      // 7. Provision upstream subscription & renew it
      const provRes = await svc.provisioningService.executeOrder(order.id);
      expect(provRes.outcome).toBe('completed');
      if (provRes.outcome !== 'completed') throw new Error('Expected completed');

      const renewOrder = svc.orderService.createWalletOrder({
        userId: buyer.id,
        orderType: 'renew',
        variantId: variant.id,
        targetSubscriptionId: provRes.subscription.id,
        renewalWarningAcknowledged: true,
        idempotencyKey: 'renew-idem-1',
      });
      const renewProv = await svc.provisioningService.executeOrder(renewOrder.id);

      const buyerBalance = svc.walletService.getBalance(buyer.id);
      const referrerBalance = svc.walletService.getBalance(referrer.id);
      const dbOrder = inst.db.select().from(orders).where(eq(orders.id, order.id)).get();
      const dbReceipt = inst.db.select().from(receipts).where(eq(receipts.id, receipt.id)).get();
      const dbSubs = inst.db.select().from(subscriptions).where(eq(subscriptions.userId, buyer.id)).all();

      return {
        magicBlocked,
        storedMime: storedBytes?.mime,
        storedSize: storedBytes?.bytes.byteLength,
        reviewOutcome: reviewRes.outcome,
        orderId: order.id,
        retrySameId: orderIdemRetry.id === order.id,
        orderAmount: dbOrder?.amountToman,
        orderDiscount: dbOrder?.discountToman,
        renewOutcome: renewProv.outcome,
        buyerBalance,
        referrerBalance,
        receiptStatus: dbReceipt?.status,
        subsCount: dbSubs.length,
        createCalls: svc.mockAdapter.createCalls,
        renewCalls: svc.mockAdapter.renewCalls,
      };
    });

    expect(out.magicBlocked).toBe(true);
    expect(out.storedMime).toBe('image/png');
    expect(out.storedSize).toBeGreaterThan(100);
    expect(out.reviewOutcome).toBe('approved');
    expect(out.retrySameId).toBe(true);
    expect(out.orderAmount).toBe(96_000);
    expect(out.orderDiscount).toBe(24_000);
    expect(out.renewOutcome).toBe('completed');
    expect(out.buyerBalance).toBe(34_000); // 250k - 96k purchase - 120k renewal
    expect(out.referrerBalance).toBe(50_000); // 20% of 250k
    expect(out.receiptStatus).toBe('approved');
  });
});
